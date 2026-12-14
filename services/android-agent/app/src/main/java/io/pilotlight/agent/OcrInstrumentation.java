package io.pilotlight.agent;

import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.provider.Settings;
import android.os.PowerManager;
import android.util.Log;

/**
 * 无感常驻入口：用 instrumentation 代替 Foreground Service。
 *
 * 为什么这样能"无感"：
 * - instrumentation 由 ActivityManager 托管，不是普通 App 进程，Android 不会把它
 *   当后台 App 冻结；不需要前台服务通知，也不需要桌面图标。
 * - `am instrument`（不带 -w）启动后立即返回 shell，进程留在设备上，
 *   adb 断开也不影响，和 uiautomator2 自己的 ATX 服务同理。
 * - 目标包就是自己（targetPackage = io.pilotlight.agent），
 *   instrumentation 直接跑在自己的进程里，拿得到正常 Application Context 与内置资产。
 *
 * 启动：adb shell am instrument io.pilotlight.agent/.OcrInstrumentation
 * 停止：GET /stop（调 finish()），或 adb shell am force-stop io.pilotlight.agent
 */
public class OcrInstrumentation extends Instrumentation {
    private static final String TAG = "OcrInstrumentation";
    private static final int PORT = 18080;
    /** 标记当前主进程是否已有 OcrInstrumentation 在运行，避免辅助功能重绑时重复拉起独立 :adbport 进程。 */
    public static volatile boolean ACTIVE = false;

    private OcrEngine engine;
    private OcrHttpServer server;
    private OcrTcpServer tcpServer;
    private AdbPortReporter portReporter;
    private PowerManager.WakeLock wakeLock;
    private Bundle launchArgs;

    @Override
    public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        this.launchArgs = arguments;
        Log.i(TAG, "onCreate, arguments=" + (arguments != null ? arguments.keySet() : "null"));
        // start() 会切到 instrumentation 自己的 Looper 线程并回调 onStart()
        start();
    }

    @Override
    public void onStart() {
        super.onStart();
        ACTIVE = true;
        Log.i(TAG, "onStart, pid=" + android.os.Process.myPid());

        // 持有部分唤醒锁：设备息屏时 CPU 仍可用，避免 OCR 中途被 Doze 冻结。
        // 注意：instrumentation 进程优先级较高，这把锁只是保险。
        PowerManager pm = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ocrservice:instrumentation");
            wakeLock.setReferenceCounted(false);
            try {
                wakeLock.acquire();
                Log.i(TAG, "wakeLock acquired");
            } catch (Exception e) {
                Log.w(TAG, "wakeLock failed: " + e.getMessage());
            }
        }

        // 部分定制 ROM 的 BOOT_COMPLETED 受自启动列表限制，在此顺带写入后台自启动兼容标记，
        // 提高下次开机 receiver 被正常投递的概率。
        try {
            Context context = getContext();
            Settings.Secure.putInt(context.getContentResolver(), context.getPackageName() + "_op_56", 4);
        } catch (Exception e) {
            Log.w(TAG, "Flyme autostart flag failed: " + e.getMessage());
        }

        // Flyme 实测把 BOOT_COMPLETED 标成 “Background execution not allowed [3rd app]”，
        // 即使开了后台/自启动也不送。辅助功能服务由系统主动绑定，不受这条限制；
        // 有 WRITE_SECURE_SETTINGS 就可以把自己加进启用列表，一次授权长期生效。
        try {
            Context context = getContext();
            android.content.ContentResolver resolver = context.getContentResolver();
            String flat = new android.content.ComponentName(
                    context, AdbBootAccessibilityService.class).flattenToString();
            String enabled = Settings.Secure.getString(resolver, "enabled_accessibility_services");
            if (enabled == null || !enabled.contains(flat)) {
                Settings.Secure.putString(resolver, "enabled_accessibility_services",
                        enabled == null || enabled.isEmpty() ? flat : enabled + ":" + flat);
            }
            Settings.Secure.putInt(resolver, "accessibility_enabled", 1);
            Log.i(TAG, "ADB boot accessibility service enabled");
        } catch (Exception e) {
            Log.w(TAG, "ADB boot accessibility service failed: " + e.getMessage());
        }

        // 持久化服务端传入的端口主动上报配置（am instrument -e report_url ... -e report_device_id ... -e report_token ...）
        if (launchArgs != null) {
            String reportUrl = launchArgs.getString("report_url");
            String reportDeviceId = launchArgs.getString("report_device_id");
            String reportToken = launchArgs.getString("report_token");
            if (reportUrl != null && !reportUrl.isEmpty()
                    && reportDeviceId != null && !reportDeviceId.isEmpty()
                    && reportToken != null && !reportToken.isEmpty()) {
                AdbPortReporter.saveReportConfig(getContext(), reportUrl, reportDeviceId, reportToken);
            }
        }

        // 直接在 WakeLock 保护的 Instrumentation 主进程内托管端口发现、18082 查询与主动推送上报，
        // 避免再起一个 40MB 独立 :adbport 进程被 LMK 杀掉或被定制 ROM 冻结。
        try {
            portReporter = new AdbPortReporter(getContext());
            portReporter.start();
            Log.i(TAG, "in-process ADB port reporter started");
        } catch (Exception e) {
            Log.w(TAG, "in-process ADB port reporter failed: " + e.getMessage());
        }

        engine = new OcrEngine(getContext());
        // 后台线程预热 ONNX Runtime 会话与 PP-OCRv6 tiny 模型
        new Thread(engine::warmup, "ocr-warmup").start();

        try {
            server = new OcrHttpServer(PORT, engine, this::finishFromServer, getContext(), portReporter);
            server.start();
            Log.i(TAG, "HTTP server started on 0.0.0.0:" + PORT);
        } catch (Exception e) {
            Log.e(TAG, "HTTP server failed: " + e.getMessage(), e);
            finish(0, null);
        }

        // 裸 TCP 端点：仅用于对比 HTTP 通信开销，不影响主协议。
        try {
            tcpServer = new OcrTcpServer(PORT + 1, engine);
            tcpServer.start();
            Log.i(TAG, "raw TCP server started on 0.0.0.0:" + (PORT + 1));
        } catch (Exception e) {
            Log.w(TAG, "TCP server failed (non-fatal): " + e.getMessage());
        }
        // 不调用 finish()：instrumentation 保持活动，进程常驻。
    }

    /** 由 HTTP /stop 端点触发，必须在非 HTTP 工作线程调 finish()。 */
    private void finishFromServer() {
        new Thread(() -> {
            ACTIVE = false;
            Log.i(TAG, "stop requested, finishing");
            if (server != null) server.stop();
            if (tcpServer != null) tcpServer.stop();
            if (portReporter != null) portReporter.stop();
            if (engine != null) engine.close();
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
            // 显式 /stop OCR 时，交接给独立的 AdbPortService 继续保活 18082
            try {
                Context context = getContext();
                context.startForegroundService(new Intent(context, AdbPortService.class));
            } catch (Exception ignore) {}
            finish(0, null);
        }, "ocr-stop").start();
    }

    @Override
    public void onDestroy() {
        ACTIVE = false;
        Log.i(TAG, "onDestroy");
        if (server != null) server.stop();
        if (tcpServer != null) tcpServer.stop();
        if (portReporter != null) portReporter.stop();
        if (engine != null) engine.close();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }
}

package io.pilotlight.agent;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;

/**
 * 设备重启后把无线调试开关打开。
 *
 * 背景：Android 14 的安全策略会在重启时关掉「无线调试」，而 ADB Wi-Fi 2.0
 * 的自动恢复要 Android 17 才有。这个 receiver 用 adb 预先授予的
 * WRITE_SECURE_SETTINGS 直接写 Settings.Global，让 adbd 开机即重新监听
 * 无线调试（随机端口），再由 AdbPortService 把当前端口报到固定 18082，
 * 容器侧连接 5555 失败时直接改连这个随机端口。
 *
 * 注意：只写开关，不改系统属性；persist.adb.tcp.port 需要 root，普通
 * shell / app 无法修改。
 */
public class AdbBootReceiver extends BroadcastReceiver {
    private static final String TAG = "OcrAdbBoot";

    private static final long BOOT_WINDOW_MS = 180_000L;

    /** 开机 receiver 入口（强制翻转无线调试开关以应对 Android 14 重启后假开启状态）。 */
    public static void enableAdbWifiAndStartReporter(Context context) {
        enableAdbWifiAndStartReporter(context, true);
    }

    /**
     * 开机 receiver 和无界面辅助功能服务共用同一套恢复逻辑。
     *
     * @param forceToggle true 表示明确处于开机广播；false（如 APK 升级后辅助功能重绑）时，
     *                    若设备已稳定运行且无线调试本来就是开启状态，绝不翻转开关以免打断当前 ADB 端口。
     */
    public static void enableAdbWifiAndStartReporter(Context context, boolean forceToggle) {
        try {
            android.content.ContentResolver resolver = context.getContentResolver();
            boolean inBootWindow = SystemClock.elapsedRealtime() < BOOT_WINDOW_MS;
            int adbWifi = Settings.Global.getInt(resolver, "adb_wifi_enabled", 0);
            int adbEnabled = Settings.Global.getInt(resolver, "adb_enabled", 0);
            boolean needToggle = forceToggle || inBootWindow || adbWifi == 0 || adbEnabled == 0;

            if (needToggle) {
                // 重启后这两个值可能还是 1，但 adbd 不会因为“写同值”重新拉起无线调试；
                // 必须先清零再置一，让它收到一次真实变化后再监听随机端口。
                Settings.Global.putInt(resolver, "adb_enabled", 0);
                Settings.Global.putInt(resolver, "adb_wifi_enabled", 0);
                Settings.Global.putInt(resolver, "adb_enabled", 1);
                Settings.Global.putInt(resolver, "adb_wifi_enabled", 1);
                Log.i(TAG, "Restored wireless debugging flags on boot: adb_enabled=1, adb_wifi_enabled=1");
            } else {
                Log.i(TAG, "Wireless debugging already enabled outside boot window; skipping toggle to avoid resetting port");
            }
            // 部分定制 ROM（如 Flyme）的自启动列表没有标准 API：尝试写入后台自启动兼容标记，
            // 写不了不影响主流程。
            Settings.Secure.putInt(resolver, context.getPackageName() + "_op_56", 4);
            // 若 OcrInstrumentation 主进程已在运行，由它直接托管 18082 与 Push 上报，不再重复起 :adbport。
            if (!OcrInstrumentation.ACTIVE) {
                context.startForegroundService(new Intent(context, AdbPortService.class));
            }
        } catch (SecurityException exc) {
            // 权限没授上就明确报错；主机侧能从日志里看到为什么没自动开。
            Log.e(TAG, "Cannot write ADB global settings; grant permission via: adb shell pm grant "
                    + context.getPackageName() + " android.permission.WRITE_SECURE_SETTINGS", exc);
        } catch (Exception exc) {
            Log.e(TAG, "Failed to restore wireless debugging: " + exc.getMessage(), exc);
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !"android.intent.action.LOCKED_BOOT_COMPLETED".equals(action)) {
            return;
        }
        enableAdbWifiAndStartReporter(context);
    }
}

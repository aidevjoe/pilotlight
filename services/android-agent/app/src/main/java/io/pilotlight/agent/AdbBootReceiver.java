package io.pilotlight.agent;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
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

    /** 开机 receiver 和无界面辅助功能服务共用同一套恢复逻辑。 */
    public static void enableAdbWifiAndStartReporter(Context context) {
        try {
            // 重启后这两个值可能还是 1，但 adbd 不会因为“写同值”重新拉起无线调试；
            // 必须先清零再置一，让它收到一次真实变化后再监听随机端口。
            android.content.ContentResolver resolver = context.getContentResolver();
            Settings.Global.putInt(resolver, "adb_enabled", 0);
            Settings.Global.putInt(resolver, "adb_wifi_enabled", 0);
            Settings.Global.putInt(resolver, "adb_enabled", 1);
            Settings.Global.putInt(resolver, "adb_wifi_enabled", 1);
            // 部分定制 ROM（如 Flyme）的自启动列表没有标准 API：尝试写入后台自启动兼容标记，
            // 写不了不影响主流程。
            Settings.Secure.putInt(resolver, context.getPackageName() + "_op_56", 4);
            Log.i(TAG, "开机恢复无线调试开关：adb_enabled=1, adb_wifi_enabled=1");
            // 无线调试起来后端口是随机的；起一个前台服务把端口报到 18082，
            // 宿主机/容器连不上 5555 时直接查这个端口，不再依赖局域网 mDNS。
            context.startForegroundService(new Intent(context, AdbPortService.class));
        } catch (SecurityException exc) {
            // 权限没授上就明确报错；主机侧能从日志里看到为什么没自动开。
            Log.e(TAG, "无法写 ADB 全局设置，请先 adb shell pm grant "
                    + context.getPackageName() + " android.permission.WRITE_SECURE_SETTINGS", exc);
        } catch (Exception exc) {
            Log.e(TAG, "恢复无线调试失败：" + exc.getMessage(), exc);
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

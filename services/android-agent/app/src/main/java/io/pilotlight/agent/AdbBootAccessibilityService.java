package io.pilotlight.agent;

import android.accessibilityservice.AccessibilityService;
import android.util.Log;
import android.view.accessibility.AccessibilityEvent;

/**
 * 开机恢复的第二条路：Flyme 会把第三方 BOOT_COMPLETED 按“后台执行”拦掉，
 * 但系统自己绑定的辅助功能服务不受这条限制。OCR instrumentation 正常启动时
 * 会把自己写进 enabled_accessibility_services；之后每次开机系统都会 bind 这里，
 * 由这里复用 AdbBootReceiver 的恢复逻辑打开无线调试并拉起端口上报服务。
 *
 * 这个服务不读屏、不代替用户点击，onAccessibilityEvent 是空实现。
 */
public class AdbBootAccessibilityService extends AccessibilityService {
    private static final String TAG = "OcrAdbAccessibility";

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        Log.i(TAG, "System bound accessibility service; checking and restoring wireless debugging if needed");
        AdbBootReceiver.enableAdbWifiAndStartReporter(getApplicationContext(), false);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // 不需要事件，只借系统绑定时机。
    }

    @Override
    public void onInterrupt() {
        Log.w(TAG, "Accessibility service interrupted");
    }
}

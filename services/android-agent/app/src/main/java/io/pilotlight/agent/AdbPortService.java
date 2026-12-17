package io.pilotlight.agent;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

/**
 * 开机后常驻的轻量服务：把设备无线调试的随机端口暴露到 18082。
 *
 * 用前台服务只是为了在 Android 14 上能从 BOOT_COMPLETED 里活下来；
 * 通知是一条低优先级常驻通知，点不动也不影响主流程。真正在干活的
 * 是 AdbPortReporter（一个 ServerSocket + NSD 发现）。
 */
public class AdbPortService extends Service {
    private static final String TAG = "OcrAdbPortService";
    private static final String CHANNEL = "ocr-adb-port";
    private AdbPortReporter reporter;
    private PowerManager.WakeLock bootWakeLock;

    @Override
    public void onCreate() {
        super.onCreate();
        startForeground(1, notification());
        // 开机兜底窗口内申请限时唤醒锁（2 分钟），确保完成本机 NSD 解析并主动推送给服务端，不被 ROM 冻结。
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                bootWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pilotlight:adbport-boot");
                bootWakeLock.setReferenceCounted(false);
                bootWakeLock.acquire(120_000L);
            }
        } catch (Exception e) {
            Log.w(TAG, "bootWakeLock failed: " + e.getMessage());
        }
        reporter = new AdbPortReporter(this);
        reporter.start();
        Log.i(TAG, "started");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (reporter != null) reporter.stop();
        if (bootWakeLock != null && bootWakeLock.isHeld()) {
            try { bootWakeLock.release(); } catch (Exception ignore) {}
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private Notification notification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL, getString(R.string.notification_channel), NotificationManager.IMPORTANCE_LOW);
                channel.setDescription(getString(R.string.notification_channel_description));
                manager.createNotificationChannel(channel);
            }
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        return builder.setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(getString(R.string.notification_content_text))
                .setOngoing(true)
                .build();
    }
}

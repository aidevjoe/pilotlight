package io.pilotlight.agent;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 把设备当前无线调试的随机端口暴露给容器。
 *
 * Android 14 开机后无线调试端口是随机的，且部分宿主机/容器环境收不到手机 mDNS，
 * 所以由设备自己用 NSD 发现 `_adb-tls-connect._tcp.`（它自己就在广播这个服务），
 * 再在固定 TCP 端口暴露出来。宿主机/容器连不上 5555 时直接查这个 HTTP 接口。
 *
 * 不做 ADB 协议、不切端口：只报告当前端口，避免部分 ROM 上 adb pair/tcpip 卡死的问题。
 */
public final class AdbPortReporter {
    private static final String TAG = "OcrAdbPort";
    public static final int REPORT_PORT = 18082;
    private static final String SERVICE_TYPE = "_adb-tls-connect._tcp.";
    private static final AtomicInteger CURRENT_PORT = new AtomicInteger(0);

    private final Context context;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket serverSocket;
    private NsdManager nsdManager;
    private NsdManager.DiscoveryListener discoveryListener;
    private volatile boolean running = false;

    public AdbPortReporter(Context context) {
        this.context = context.getApplicationContext();
    }

    public void start() {
        if (running) return;
        running = true;
        startHttp();
        startDiscovery();
    }

    public void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignore) {}
        pool.shutdownNow();
        if (nsdManager != null && discoveryListener != null) {
            try { nsdManager.stopServiceDiscovery(discoveryListener); } catch (Exception ignore) {}
        }
    }

    private void startHttp() {
        pool.execute(() -> {
            try {
                serverSocket = new ServerSocket(REPORT_PORT);
                Log.i(TAG, "reporting adb port on 0.0.0.0:" + REPORT_PORT);
            } catch (Exception exc) {
                Log.e(TAG, "cannot bind " + REPORT_PORT + ": " + exc.getMessage());
                return;
            }
            while (running) {
                try {
                    Socket client = serverSocket.accept();
                    pool.execute(() -> answer(client));
                } catch (Exception exc) {
                    if (running) Log.w(TAG, "accept: " + exc.getMessage());
                }
            }
        });
    }

    private void answer(Socket client) {
        try {
            client.setSoTimeout(3000);
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(client.getInputStream(), StandardCharsets.ISO_8859_1));
            String request = reader.readLine();
            // 必须把 header 读完再回包：否则 close() 时内核看到未消费的入站数据会发 RST，
            // 局域网客户端会收到 "Connection reset by peer"（本机回环反而不明显）。
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                // 只读到空行，值不关心。
            }
            request = request == null ? "" : request.trim();
            int port = CURRENT_PORT.get();
            JSONObject body = new JSONObject();
            body.put("ok", true);
            body.put("service", "adb-port");
            if (port > 0) body.put("port", port);
            String payload = body.toString();
            boolean known = request.startsWith("GET /adb-port ");
            String head = (known ? "HTTP/1.1 200 OK\r\n" : "HTTP/1.1 404 Not Found\r\n")
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Content-Length: " + payload.getBytes(StandardCharsets.UTF_8).length + "\r\n"
                    + "Connection: close\r\n\r\n";
            OutputStream out = client.getOutputStream();
            out.write(head.getBytes(StandardCharsets.ISO_8859_1));
            out.write(payload.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Exception exc) {
            Log.w(TAG, "answer: " + exc.getMessage());
        } finally {
            try { client.close(); } catch (Exception ignore) {}
        }
    }

    private void startDiscovery() {
        nsdManager = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
        if (nsdManager == null) {
            Log.e(TAG, "NsdManager unavailable");
            return;
        }
        discoveryListener = new NsdManager.DiscoveryListener() {
            @Override public void onDiscoveryStarted(String serviceType) {
                Log.i(TAG, "NSD discovery started: " + serviceType);
            }
            @Override public void onStartDiscoveryFailed(String serviceType, int errorCode) {
                Log.w(TAG, "start discovery failed: " + errorCode);
            }
            @Override public void onServiceFound(NsdServiceInfo info) {
                // 我们自己的 adbd 广播；resolve 才能拿到端口。
                nsdManager.resolveService(info, new NsdManager.ResolveListener() {
                    @Override public void onResolveFailed(NsdServiceInfo info, int errorCode) {
                        Log.w(TAG, "resolve failed: " + errorCode);
                    }
                    @Override public void onServiceResolved(NsdServiceInfo info) {
                        int port = info.getPort();
                        InetAddress host = info.getHost();
                        if (port > 0) {
                            CURRENT_PORT.set(port);
                            Log.i(TAG, "adb port resolved: " + (host == null ? "?" : host.getHostAddress()) + ":" + port);
                        }
                    }
                });
            }
            @Override public void onServiceLost(NsdServiceInfo info) { CURRENT_PORT.set(0); }
            @Override public void onDiscoveryStopped(String serviceType) { }
            @Override public void onStopDiscoveryFailed(String serviceType, int errorCode) { }
        };
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discoveryListener);
        } catch (Exception exc) {
            Log.e(TAG, "discoverServices: " + exc.getMessage());
        }
    }
}

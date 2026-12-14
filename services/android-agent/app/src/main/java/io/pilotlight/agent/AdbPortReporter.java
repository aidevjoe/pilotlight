package io.pilotlight.agent;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 把设备当前无线调试的随机端口暴露给控制台，并在端口变化时主动推送上报。
 *
 * 关键修复与保障：
 * 1. 串行队列执行 NsdManager.resolveService，避免多台安卓设备同局域网触发
 *    FAILURE_ALREADY_ACTIVE (3) 导致丢失本机服务；
 * 2. 严格校验解析出的 host 必须属于本机网卡 IP（或回环地址），绝不把局域网里
 *    其它手机的端口误报成自己的；
 * 3. onServiceLost 仅在服务名匹配本机已解析服务时清零，不受其它设备上下线干扰；
 * 4. 持久化回调配置到设备保护存储（兼容 Direct Boot），解析到本机新端口时主动
 *    POST 上报给 Pilotlight 服务端，并保留 18082 本地查询接口作为兜底。
 */
public final class AdbPortReporter {
    private static final String TAG = "OcrAdbPort";
    public static final int REPORT_PORT = 18082;
    private static final String SERVICE_TYPE = "_adb-tls-connect._tcp.";
    private static final String CONFIG_FILENAME = "pilotlight_report.json";
    private static final long[] PUSH_RETRY_DELAYS_SEC = new long[]{2L, 6L, 15L};

    private final Context context;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
    private final AtomicInteger currentPort = new AtomicInteger(0);
    private final Object resolveLock = new Object();
    private final ArrayDeque<ResolveTask> resolveQueue = new ArrayDeque<>();

    private ServerSocket serverSocket;
    private NsdManager nsdManager;
    private NsdManager.DiscoveryListener discoveryListener;
    private boolean resolving = false;
    private volatile boolean running = false;
    private volatile String currentHost = "";
    private volatile String ownedServiceName = null;
    private volatile ReportConfig reportConfig = null;
    private volatile int lastPushedPort = 0;
    private volatile int inFlightPushPort = 0;
    private volatile String lastPushedUrl = "";

    private static final class ResolveTask {
        final NsdServiceInfo info;
        final int attempt;

        ResolveTask(NsdServiceInfo info, int attempt) {
            this.info = info;
            this.attempt = attempt;
        }
    }

    public static final class ReportConfig {
        public final String reportUrl;
        public final String deviceId;
        public final String token;

        public ReportConfig(String reportUrl, String deviceId, String token) {
            this.reportUrl = reportUrl;
            this.deviceId = deviceId;
            this.token = token;
        }

        public boolean isValid() {
            return reportUrl != null
                    && (reportUrl.startsWith("http://") || reportUrl.startsWith("https://"))
                    && deviceId != null && !deviceId.isEmpty()
                    && token != null && !token.isEmpty();
        }
    }

    public AdbPortReporter(Context context) {
        this.context = context.getApplicationContext();
    }

    private static File resolveConfigFile(Context context) {
        Context storageCtx = context.getApplicationContext();
        try {
            storageCtx = storageCtx.createDeviceProtectedStorageContext();
        } catch (Exception ignore) {
            // 回退默认存储目录
        }
        return new File(storageCtx.getFilesDir(), CONFIG_FILENAME);
    }

    public static boolean saveReportConfig(Context context, String reportUrl, String deviceId, String token) {
        String url = reportUrl == null ? "" : reportUrl.trim();
        String dev = deviceId == null ? "" : deviceId.trim();
        String tok = token == null ? "" : token.trim();
        ReportConfig cfg = new ReportConfig(url, dev, tok);
        if (!cfg.isValid()) {
            return false;
        }
        try {
            File target = resolveConfigFile(context);
            File parent = target.getParentFile();
            if (parent != null && !parent.exists()) {
                parent.mkdirs();
            }
            JSONObject obj = new JSONObject();
            obj.put("reportUrl", url);
            obj.put("deviceId", dev);
            obj.put("token", tok);
            File tmp = new File(target.getParentFile(), CONFIG_FILENAME + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(obj.toString().getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            if (!tmp.renameTo(target)) {
                try (FileOutputStream out = new FileOutputStream(target)) {
                    out.write(obj.toString().getBytes(StandardCharsets.UTF_8));
                    out.flush();
                }
                tmp.delete();
            }
            Log.i(TAG, "saved push report config for device=" + dev + " url=" + url);
            return true;
        } catch (Exception exc) {
            Log.w(TAG, "saveReportConfig failed: " + exc.getMessage());
            return false;
        }
    }

    public static ReportConfig loadReportConfig(Context context) {
        try {
            File file = resolveConfigFile(context);
            if (!file.isFile() || file.length() <= 0 || file.length() > 16384) {
                return null;
            }
            byte[] data = new byte[(int) file.length()];
            try (FileInputStream in = new FileInputStream(file)) {
                int off = 0;
                while (off < data.length) {
                    int n = in.read(data, off, data.length - off);
                    if (n < 0) break;
                    off += n;
                }
            }
            JSONObject obj = new JSONObject(new String(data, StandardCharsets.UTF_8));
            ReportConfig cfg = new ReportConfig(
                    obj.optString("reportUrl", "").trim(),
                    obj.optString("deviceId", "").trim(),
                    obj.optString("token", "").trim());
            return cfg.isValid() ? cfg : null;
        } catch (Exception exc) {
            Log.w(TAG, "loadReportConfig failed: " + exc.getMessage());
            return null;
        }
    }

    public int getCurrentPort() {
        return currentPort.get();
    }

    public String getCurrentHost() {
        return currentHost;
    }

    public JSONObject buildStatusJson() {
        JSONObject body = new JSONObject();
        try {
            int port = currentPort.get();
            body.put("ok", true);
            body.put("service", "adb-port");
            if (port > 0) {
                body.put("port", port);
            }
            String host = currentHost;
            if (host != null && !host.isEmpty()) {
                body.put("host", host);
            }
        } catch (Exception ignore) {
        }
        return body;
    }

    public void reloadReportConfigAndPush() {
        reportConfig = loadReportConfig(context);
        int port = currentPort.get();
        if (running && port > 0 && reportConfig != null) {
            lastPushedPort = 0;
            schedulePush(port, currentHost, 0);
        }
    }

    public void start() {
        if (running) return;
        running = true;
        reportConfig = loadReportConfig(context);
        startHttp();
        startDiscovery();
        scheduler.scheduleWithFixedDelay(this::watchdogTick, 30L, 30L, TimeUnit.SECONDS);
    }

    public void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignore) {}
        stopDiscoveryQuietly();
        synchronized (resolveLock) {
            resolveQueue.clear();
            resolving = false;
        }
        scheduler.shutdownNow();
        pool.shutdownNow();
    }

    private void watchdogTick() {
        if (!running) return;
        int port = currentPort.get();
        if (port <= 0) {
            Log.d(TAG, "watchdog: no local adb port yet, restarting NSD discovery");
            stopDiscoveryQuietly();
            startDiscovery();
            return;
        }
        ReportConfig cfg = reportConfig;
        if (cfg != null && cfg.isValid()
                && (lastPushedPort != port || !cfg.reportUrl.equals(lastPushedUrl))) {
            schedulePush(port, currentHost, 0);
        }
    }

    private void startHttp() {
        pool.execute(() -> {
            try {
                ServerSocket ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new InetSocketAddress(REPORT_PORT));
                serverSocket = ss;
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
            String payload = buildStatusJson().toString();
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

    private void stopDiscoveryQuietly() {
        NsdManager mgr = nsdManager;
        NsdManager.DiscoveryListener listener = discoveryListener;
        discoveryListener = null;
        if (mgr != null && listener != null) {
            try { mgr.stopServiceDiscovery(listener); } catch (Exception ignore) {}
        }
    }

    private void startDiscovery() {
        nsdManager = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
        if (nsdManager == null) {
            Log.e(TAG, "NsdManager unavailable");
            return;
        }
        NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override public void onDiscoveryStarted(String serviceType) {
                Log.i(TAG, "NSD discovery started: " + serviceType);
            }
            @Override public void onStartDiscoveryFailed(String serviceType, int errorCode) {
                Log.w(TAG, "start discovery failed: " + errorCode);
                if (discoveryListener == this) discoveryListener = null;
            }
            @Override public void onServiceFound(NsdServiceInfo info) {
                if (!running || info == null) return;
                enqueueResolve(new ResolveTask(info, 0));
            }
            @Override public void onServiceLost(NsdServiceInfo info) {
                if (info == null) return;
                String lostName = info.getServiceName();
                String owned = ownedServiceName;
                if (owned != null && owned.equals(lostName)) {
                    Log.i(TAG, "local adb service lost: " + lostName);
                    ownedServiceName = null;
                    currentPort.set(0);
                    lastPushedPort = 0;
                }
            }
            @Override public void onDiscoveryStopped(String serviceType) {
                if (discoveryListener == this) discoveryListener = null;
            }
            @Override public void onStopDiscoveryFailed(String serviceType, int errorCode) { }
        };
        discoveryListener = listener;
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener);
        } catch (Exception exc) {
            Log.e(TAG, "discoverServices: " + exc.getMessage());
        }
    }

    private void enqueueResolve(ResolveTask task) {
        synchronized (resolveLock) {
            if (resolveQueue.size() >= 32) {
                resolveQueue.pollFirst();
            }
            resolveQueue.addLast(task);
        }
        drainResolveQueue();
    }

    private void drainResolveQueue() {
        if (!running || nsdManager == null) return;
        final ResolveTask next;
        synchronized (resolveLock) {
            if (resolving || resolveQueue.isEmpty()) {
                return;
            }
            next = resolveQueue.pollFirst();
            resolving = true;
        }
        try {
            nsdManager.resolveService(next.info, new NsdManager.ResolveListener() {
                @Override
                public void onResolveFailed(NsdServiceInfo info, int errorCode) {
                    Log.w(TAG, "resolve failed: " + errorCode + " (" + info.getServiceName() + ")");
                    synchronized (resolveLock) {
                        resolving = false;
                    }
                    if (running && errorCode == NsdManager.FAILURE_ALREADY_ACTIVE && next.attempt < 3) {
                        scheduler.schedule(
                                () -> enqueueResolve(new ResolveTask(next.info, next.attempt + 1)),
                                250L * (next.attempt + 1),
                                TimeUnit.MILLISECONDS);
                    } else {
                        drainResolveQueue();
                    }
                }

                @Override
                public void onServiceResolved(NsdServiceInfo info) {
                    try {
                        handleResolvedService(info);
                    } finally {
                        synchronized (resolveLock) {
                            resolving = false;
                        }
                        drainResolveQueue();
                    }
                }
            });
        } catch (Exception exc) {
            Log.w(TAG, "resolveService threw: " + exc.getMessage());
            synchronized (resolveLock) {
                resolving = false;
            }
            drainResolveQueue();
        }
    }

    private void handleResolvedService(NsdServiceInfo info) {
        int port = info.getPort();
        InetAddress host = info.getHost();
        if (port <= 0 || host == null) {
            return;
        }
        String hostAddr = normalizeAddress(host);
        if (!isLocalDeviceAddress(host, hostAddr)) {
            Log.d(TAG, "ignoring remote adb service: " + hostAddr + ":" + port + " (" + info.getServiceName() + ")");
            return;
        }
        int prevPort = currentPort.getAndSet(port);
        // 优先保留非回环的 IPv4 地址，避免被后续 IPv6 链路本地地址或 127.0.0.1 覆盖
        String reportedHost = host.isLoopbackAddress() ? "" : hostAddr;
        boolean incomingIpv4 = (host instanceof Inet4Address) && !host.isLoopbackAddress();
        if (incomingIpv4 || currentHost.isEmpty() || !currentHost.contains(".")) {
            if (!reportedHost.isEmpty()) {
                currentHost = reportedHost;
            }
        }
        ownedServiceName = info.getServiceName();
        Log.i(TAG, "local adb port resolved: " + hostAddr + ":" + port + " (" + ownedServiceName + ")");
        if ((prevPort != port || lastPushedPort != port) && inFlightPushPort != port) {
            schedulePush(port, currentHost, 0);
        }
    }

    private static String normalizeAddress(InetAddress addr) {
        String raw = addr.getHostAddress();
        if (raw == null) return "";
        int pct = raw.indexOf('%');
        return pct > 0 ? raw.substring(0, pct) : raw;
    }

    private static boolean isLocalDeviceAddress(InetAddress host, String normalizedHost) {
        if (host.isLoopbackAddress()) {
            return true;
        }
        if (normalizedHost.isEmpty()) {
            return false;
        }
        Set<String> localIps = collectLocalIpAddresses();
        return localIps.contains(normalizedHost);
    }

    private static Set<String> collectLocalIpAddresses() {
        Set<String> ips = new HashSet<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                try {
                    if (!iface.isUp()) continue;
                } catch (Exception ignore) {
                    continue;
                }
                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    String addr = normalizeAddress(addrs.nextElement());
                    if (!addr.isEmpty()) {
                        ips.add(addr);
                    }
                }
            }
        } catch (Exception exc) {
            Log.w(TAG, "collectLocalIpAddresses failed: " + exc.getMessage());
        }
        return ips;
    }

    private void schedulePush(int port, String host, int attempt) {
        if (!running || port <= 0) return;
        ReportConfig cfg = reportConfig;
        if (cfg == null || !cfg.isValid()) return;
        if (attempt == 0) {
            if (inFlightPushPort == port) return;
            inFlightPushPort = port;
            pool.execute(() -> pushPortOnce(cfg, port, host, 0));
            return;
        }
        if (attempt > PUSH_RETRY_DELAYS_SEC.length) {
            return;
        }
        long delaySec = PUSH_RETRY_DELAYS_SEC[attempt - 1];
        scheduler.schedule(() -> {
            if (!running || currentPort.get() != port) return;
            ReportConfig latest = reportConfig;
            if (latest == null || !latest.isValid()) return;
            if (inFlightPushPort == port) return;
            inFlightPushPort = port;
            pool.execute(() -> pushPortOnce(latest, port, host, attempt));
        }, delaySec, TimeUnit.SECONDS);
    }

    private void pushPortOnce(ReportConfig cfg, int port, String host, int attempt) {
        HttpURLConnection conn = null;
        boolean shouldRetry = false;
        try {
            if (!running || currentPort.get() != port) return;
            URL url = new URL(cfg.reportUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(4000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("X-Pilotlight-Agent-Token", cfg.token);

            JSONObject payload = new JSONObject();
            payload.put("deviceId", cfg.deviceId);
            payload.put("port", port);
            if (host != null && !host.isEmpty()) {
                payload.put("host", host);
            }
            payload.put("source", "android-agent");

            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(bytes);
                out.flush();
            }

            int status = conn.getResponseCode();
            if (status >= 200 && status < 300) {
                lastPushedPort = port;
                lastPushedUrl = cfg.reportUrl;
                Log.i(TAG, "pushed local adb port " + port + " to " + cfg.reportUrl + " (HTTP " + status + ")");
            } else if (status == 401 || status == 403 || status == 404) {
                Log.w(TAG, "push rejected (HTTP " + status + "), stopping retries for current config");
            } else {
                Log.w(TAG, "push returned HTTP " + status + ", will retry");
                shouldRetry = true;
            }
        } catch (Exception exc) {
            Log.w(TAG, "push port " + port + " failed (attempt " + (attempt + 1) + "): " + exc.getMessage());
            shouldRetry = true;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
            if (inFlightPushPort == port) {
                inFlightPushPort = 0;
            }
        }
        if (shouldRetry) {
            schedulePush(port, host, attempt + 1);
        }
    }
}

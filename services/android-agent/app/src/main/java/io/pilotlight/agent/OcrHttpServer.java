package io.pilotlight.agent;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 极简 HTTP 服务（原生 ServerSocket）：
 * - GET  /ping → {"ok":true}
 * - POST /ocr  → body 为 JPEG 二进制，返回 {"nodes":[...]}
 * 一次性读完整个请求到 byte[]，再手动切 header/body，避免 BufferedReader 预读导致错位。
 */
public class OcrHttpServer {
    private static final String TAG = "OcrHttpServer";
    private static final int MAX_HEADER_BYTES = 16 * 1024;
    private static final int MAX_BODY_BYTES = 16 * 1024 * 1024;
    private final OcrEngine engine;
    private final ServerSocket serverSocket;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Runnable onStop;
    private final Context appContext;
    private final AdbPortReporter portReporter;
    private volatile boolean running = true;

    public OcrHttpServer(int port, OcrEngine engine) throws Exception {
        this(port, engine, null, null, null);
    }

    public OcrHttpServer(int port, OcrEngine engine, Runnable onStop) throws Exception {
        this(port, engine, onStop, null, null);
    }

    public OcrHttpServer(
            int port,
            OcrEngine engine,
            Runnable onStop,
            Context context,
            AdbPortReporter portReporter) throws Exception {
        this.engine = engine;
        this.onStop = onStop;
        this.appContext = context != null ? context.getApplicationContext() : null;
        this.portReporter = portReporter;
        // 绑定 0.0.0.0 让容器可以直连设备 IP，不依赖 adb forward。
        this.serverSocket = new ServerSocket(port);
        Log.i(TAG, "listening on 0.0.0.0:" + port);
    }

    public void start() {
        pool.execute(() -> {
            while (running) {
                try {
                    Socket client = serverSocket.accept();
                    pool.execute(() -> handle(client));
                } catch (Exception e) {
                    if (running) Log.e(TAG, "accept: " + e.getMessage());
                }
            }
        });
    }

    public void stop() {
        running = false;
        try { serverSocket.close(); } catch (Exception ignore) {}
        pool.shutdownNow();
    }

    private void handle(Socket client) {
        int served = 0;
        try {
            client.setSoTimeout(60000); // 空闲 60s 自动关闭，避免线程泄漏同时减少任务间隔内的重连
            // 注意：执行中不能再调用 setSoTimeout 改变语义；之前偶发的 POST 卡住是旧版未关闭 socket 导致。
            InputStream in = client.getInputStream();
            while (running && !client.isClosed()) {
                // 逐字节读 header，直到 \r\n\r\n（不用 BufferedReader，避免预读 body），并限制最大长度防止 OOM
                ByteArrayOutputStream hbuf = new ByteArrayOutputStream();
                int b3 = -1, b2 = -1, b1 = -1, cur = -1;
                boolean headerTooLarge = false;
                while ((cur = in.read()) != -1) {
                    hbuf.write(cur);
                    if (hbuf.size() > MAX_HEADER_BYTES) {
                        headerTooLarge = true;
                        break;
                    }
                    if (b3 == '\r' && b2 == '\n' && b1 == '\r' && cur == '\n') {
                        break;
                    }
                    b3 = b2;
                    b2 = b1;
                    b1 = cur;
                }
                if (headerTooLarge) {
                    respond(client, 431, "{\"error\":\"request header too large\"}", false);
                    break;
                }
                if (cur == -1) break; // 客户端主动关闭
                // 兼容 Android 8~12（API < 33）：ByteArrayOutputStream.toString(Charset) 仅 API 33+ 可用
                String headers = new String(hbuf.toByteArray(), StandardCharsets.ISO_8859_1);
                String[] lines = headers.split("\r\n");
                String[] req = lines.length > 0 ? lines[0].split(" ") : new String[0];
                if (req.length < 2) {
                    respond(client, 400, "{\"error\":\"bad request\"}", false);
                    break;
                }
                String method = req[0], path = req[1];

                int contentLength = 0;
                boolean keepAlive = true;
                boolean invalidLength = false;
                for (String l : lines) {
                    String low = l.toLowerCase();
                    if (low.startsWith("content-length:")) {
                        try {
                            contentLength = Integer.parseInt(l.substring(15).trim());
                        } catch (NumberFormatException nfe) {
                            invalidLength = true;
                        }
                    } else if (low.startsWith("connection:")) {
                        keepAlive = !low.contains("close");
                    }
                }
                if (invalidLength || contentLength < 0) {
                    respond(client, 400, "{\"error\":\"invalid content-length\"}", false);
                    break;
                }
                if (contentLength > MAX_BODY_BYTES) {
                    respond(client, 413, "{\"error\":\"payload too large\"}", false);
                    break;
                }
                byte[] body = new byte[contentLength];
                int off = 0;
                while (off < contentLength) {
                    int n = in.read(body, off, contentLength - off);
                    if (n < 0) break;
                    off += n;
                }
                if (off < contentLength) {
                    respond(client, 400, "{\"error\":\"incomplete request body\"}", false);
                    break;
                }

                int status = 200;
                String out;
                if ("GET".equals(method) && "/ping".equals(path)) {
                    out = "{\"ok\":true,\"service\":\"ocr\",\"mode\":\"instrumentation\"}";
                } else if ("GET".equals(method) && "/adb-port".equals(path)) {
                    out = portReporter != null
                            ? portReporter.buildStatusJson().toString()
                            : "{\"ok\":true,\"service\":\"adb-port\"}";
                } else if ("POST".equals(method) && "/agent-config".equals(path)) {
                    if (appContext == null) {
                        out = "{\"ok\":false,\"error\":\"no context\"}";
                    } else {
                        JSONObject cfg = new JSONObject(new String(body, 0, off, StandardCharsets.UTF_8));
                        boolean saved = AdbPortReporter.saveReportConfig(
                                appContext,
                                cfg.optString("reportUrl", ""),
                                cfg.optString("deviceId", ""),
                                cfg.optString("token", ""));
                        if (saved && portReporter != null) {
                            portReporter.reloadReportConfigAndPush();
                        }
                        out = saved ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"invalid config\"}";
                    }
                } else if ("GET".equals(method) && "/stop".equals(path)) {
                    out = "{\"ok\":true,\"stopping\":true}";
                    // 先回包再停，否则客户端读不到响应
                    respond(client, 200, out, false);
                    if (onStop != null) onStop.run();
                    return;
                } else if ("POST".equals(method) && "/ocr".equals(path)) {
                    long t0 = System.nanoTime();
                    JSONObject result = engine.recognize(body);
                    long ms = (System.nanoTime() - t0) / 1_000_000;
                    result.put("server_ms", ms);
                    result.put("image_bytes", off);
                    Log.d(TAG, "ocr " + ms + "ms, bytes=" + off + ", nodes=" + result.getJSONArray("nodes").length());
                    out = result.toString();
                } else {
                    status = 404;
                    out = "{\"error\":\"not found\"}";
                }
                respond(client, status, out, keepAlive);
                served++;
                if (!keepAlive) break;
            }
            Log.d(TAG, "connection closed after " + served + " requests");
        } catch (java.net.SocketTimeoutException e) {
            Log.d(TAG, "idle timeout after " + served + " requests");
        } catch (Throwable e) {
            Log.e(TAG, "handle: " + e.getMessage(), e);
            String msg = String.valueOf(e.getMessage()).replace("\"", "'").replace("\n", " ");
            respond(client, 500, "{\"error\":\"" + msg + "\"}", false);
        } finally {
            try { client.close(); } catch (Exception ignore) {}
        }
    }

    private static String reasonPhrase(int code) {
        switch (code) {
            case 200: return "OK";
            case 400: return "Bad Request";
            case 404: return "Not Found";
            case 413: return "Payload Too Large";
            case 431: return "Request Header Fields Too Large";
            default: return "Error";
        }
    }

    private static void respond(Socket client, int code, String body, boolean keepAlive) {
        try {
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            OutputStream out = client.getOutputStream();
            DataOutputStream w = new DataOutputStream(out);
            w.writeBytes("HTTP/1.1 " + code + " " + reasonPhrase(code) + "\r\n");
            w.writeBytes("Content-Type: application/json; charset=utf-8\r\n");
            w.writeBytes("Content-Length: " + b.length + "\r\n");
            w.writeBytes("Connection: " + (keepAlive ? "keep-alive" : "close") + "\r\n\r\n");
            w.write(b);
            w.flush();
        } catch (Exception e) {
            Log.e(TAG, "respond: " + e.getMessage());
        }
    }
}

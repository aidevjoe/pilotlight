package io.pilotlight.agent;

import android.graphics.BitmapFactory;
import android.util.Log;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 裸 TCP 端点，用于对比 HTTP 的通信开销。
 *
 * 协议（极简，无 HTTP 头、无分块）：
 *   请求: [4 字节 big-endian 长度][JPEG 字节]
 *   响应: [4 字节 big-endian 长度][JSON 字节]
 * 单连接循环处理多个请求，天然长连接。
 */
public class OcrTcpServer {
    private static final String TAG = "OcrTcpServer";
    private final OcrEngine engine;
    private final ServerSocket serverSocket;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private volatile boolean running = true;

    public OcrTcpServer(int port, OcrEngine engine) throws Exception {
        this.engine = engine;
        this.serverSocket = new ServerSocket(port);
        Log.i(TAG, "raw TCP listening on 0.0.0.0:" + port);
    }

    public void start() {
        pool.execute(() -> {
            while (running) {
                try {
                    Socket c = serverSocket.accept();
                    pool.execute(() -> handle(c));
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

    private static boolean isHeartbeat(byte[] jpeg) {
        try {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, opts);
            return opts.outWidth > 0 && opts.outWidth <= 64 && opts.outHeight > 0 && opts.outHeight <= 64;
        } catch (Exception e) {
            return false;
        }
    }

    private void handle(Socket client) {
        try {
            client.setSoTimeout(60000); // 空闲 60s 关闭，避免线程泄漏同时减少任务间隔内的重连
            InputStream in = client.getInputStream();
            OutputStream out = client.getOutputStream();
            DataInputStream din = new DataInputStream(in);
            DataOutputStream dout = new DataOutputStream(out);
            while (running && !client.isClosed()) {
                int len;
                try {
                    len = din.readInt();
                } catch (java.io.EOFException eof) {
                    break;
                }
                if (len <= 0 || len > 16 * 1024 * 1024) {
                    Log.w(TAG, "bad length " + len);
                    break;
                }
                byte[] jpeg = new byte[len];
                din.readFully(jpeg);

                long t0 = System.nanoTime();
                // 控制台保温心跳（≤64x64 的极小图）：跑一次合成文字的完整推理保持热状态，
                // 响应仍为合法 OCR JSON，协议无需变更。
                boolean heartbeat = isHeartbeat(jpeg);
                if (heartbeat) {
                    engine.keepWarm();
                }
                String json = engine.recognize(jpeg).toString();
                long ms = (System.nanoTime() - t0) / 1_000_000;
                byte[] resp = json.getBytes(StandardCharsets.UTF_8);
                dout.writeInt(resp.length);
                dout.write(resp);
                dout.flush();
                Log.i(TAG, "tcp ocr " + (heartbeat ? "[keepwarm] " : "") + ms + "ms, bytes=" + len + ", resp=" + resp.length);
            }
        } catch (java.net.SocketTimeoutException e) {
            Log.d(TAG, "idle timeout");
        } catch (Exception e) {
            Log.e(TAG, "handle: " + e.getMessage(), e);
        } finally {
            try { client.close(); } catch (Exception ignore) {}
        }
    }
}

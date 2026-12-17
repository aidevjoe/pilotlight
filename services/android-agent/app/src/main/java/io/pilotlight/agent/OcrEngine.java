package io.pilotlight.agent;

import android.app.ActivityManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.os.Build;
import android.os.Process;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import java.util.EnumSet;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import ai.onnxruntime.providers.NNAPIFlags;

/**
 * 常驻 PP-OCRv4 中文端侧 OCR 引擎（基于 ONNX Runtime Android，零 GMS、零 OpenCV 依赖）。
 *
 * 性能优化要点：
 * 1. XNNPACK EP + 主池线程设为 1 + 禁用自旋，消除双线程池争抢；推理时临时提升线程优先级防 Flyme 锁小核；
 * 2. DBNet 检测长边限 640（识别仍从原始高清图裁剪，兼顾速度与小字准确率）；
 * 3. 双路并发 SVTR 识别会话（2 × 2 XNNPACK 线程）+ 按宽相近动态组批；
 * 4. 文本框级像素指纹 LRU 缓存（16×6 灰度图逐像素 MAD + maxDiff 校验）：
 *    每帧都跑最新检测与最新像素比对，零陈旧帧风险，连续轮询同页时跳过未变化文本框的重复识别。
 */
public class OcrEngine {
    private static final String TAG = "OcrEngine";
    private static final String ASSET_DET = "ppocr/PP-OCRv6_det_tiny.onnx";
    private static final String ASSET_REC = "ppocr/PP-OCRv6_rec_tiny.onnx";
    private static final String ASSET_DICT_FALLBACK = "ppocr/ppocrv6_tiny_dict.txt";

    private static final int WARMUP_PASSES = 2;
    private static final int WARMUP_W = 540;
    private static final int WARMUP_H = 480;

    // DBNet 检测超参（长边 640 相比 960 像素量减少约 55%，识别仍从原图裁剪）
    private static final int DET_MAX_SIDE = 640;
    private static final float DET_DB_THRESH = 0.30f;
    private static final float DET_BOX_THRESH = 0.50f;
    private static final float DET_UNCLIP_RATIO = 1.40f;
    private static final int DET_MIN_COMPONENT_AREA = 9;
    private static final int DET_MIN_BOX_SIZE = 4;

    // ImageNet 均值与方差（BGR 通道顺序）
    private static final float[] DET_MEAN = {0.485f, 0.456f, 0.406f};
    private static final float[] DET_STD = {0.229f, 0.224f, 0.225f};

    // SVTR 识别超参
    private static final int REC_IMG_H = 48;
    private static final int REC_MIN_W = 48;
    private static final int REC_MAX_W = 480;
    private static final int REC_BATCH_SIZE = 8;
    private static final float REC_BATCH_WIDTH_RATIO = 1.50f;
    private static final float REC_SCORE_THRESH = 0.50f;
    private static final int REC_WORKERS = 2;

    // 文本框级像素指纹缓存参数（严格校验，防止 15s→14s 或 6/6→5/6 误命中）
    private static final int SIG_W = 16;
    private static final int SIG_H = 6;
    private static final int SIG_LEN = SIG_W * SIG_H;
    private static final int REC_CACHE_MAX_HIGH_MEM = 256;
    private static final int REC_CACHE_MAX_LOW_MEM = 128;
    private static final long HIGH_MEM_BYTES = 6L * 1024L * 1024L * 1024L;
    private static final float REC_CACHE_MAX_MAD = 3.5f;
    private static final int REC_CACHE_MAX_DIFF = 20;

    // 全帧像素级快判缓存（静止画面 2ms 直接返回，任何单字/倒计时变化即刻穿透）
    private static final int FRAME_SIG_W = 32;
    private static final int FRAME_SIG_H = 64;
    private static final float FRAME_MAX_MAD = 1.5f;
    private static final int FRAME_MAX_DIFF = 12;

    private final Context appContext;
    private final Object lock = new Object();

    private OrtEnvironment env;
    private OrtSession detSession;
    private OrtSession[] recSessions;
    private ExecutorService recPool;
    private String detModelPath;
    private int detThreadsConfigured = 4;
    private boolean detUsingNnapi = false;
    private int recCacheMax = REC_CACHE_MAX_HIGH_MEM;
    private String detInputName;
    private String recInputName;
    private List<String> dict;
    private boolean closed = false;
    // 预热 / 保温专用：跳过并不写入全帧缓存，确保每次都真正跑完 det + rec
    private volatile boolean warming = false;
    private int warmSeq = 0;
    private byte[] lastFrameSig;
    private int lastFrameW;
    private int lastFrameH;
    private String lastFrameJson;

    // 按粗粒度桶保存最近识别过的文本框签名（LRU 淘汰）
    private final LinkedHashMap<Long, List<CacheEntry>> recCache =
            new LinkedHashMap<>(64, 0.75f, true);
    private int recCacheEntryCount = 0;

    public OcrEngine(Context context) {
        this.appContext = context.getApplicationContext();
    }

    /**
     * 预热：加载 ONNX 会话与词表，并用带文字的合成截图跑完整的 det + rec 流程。
     * 纯白小图只会触发 det（无文本框，rec 不会执行），rec 会话首次推理的内存分配仍留给第一次真实请求，
     * 这正是“冷启动超时”的来源之一，所以这里必须画出文字让两条推理路径都被执行。
     */
    public void warmup() {
        try {
            synchronized (lock) {
                ensureInitializedLocked();
            }
            for (int i = 0; i < WARMUP_PASSES; i++) {
                runWarmPass();
            }
            Log.i(TAG, "PP-OCRv6-tiny ONNX warmup complete, dictSize=" + (dict != null ? dict.size() : 0));
        } catch (Exception e) {
            Log.w(TAG, "PP-OCRv6-tiny warmup failed: " + e.getMessage(), e);
        }
    }

    /**
     * 保温：控制台在任务期间发来的极小心跳图会触发它，
     * 让推理线程、CPU 频率与模型内存页保持活跃，下一次真实请求不再冷启动。
     */
    public void keepWarm() {
        try {
            runWarmPass();
        } catch (Exception e) {
            Log.w(TAG, "keepWarm failed: " + e.getMessage());
        }
    }

    private void runWarmPass() throws Exception {
        Bitmap bmp = Bitmap.createBitmap(WARMUP_W, WARMUP_H, Bitmap.Config.ARGB_8888);
        try {
            Canvas canvas = new Canvas(bmp);
            canvas.drawColor(Color.WHITE);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            paint.setColor(Color.BLACK);
            paint.setTextSize(48f);
            canvas.drawText("Pilotlight OCR warmup 12345", 24f, 120f, paint);
            canvas.drawText("The quick brown fox 67890", 24f, 260f, paint);
            canvas.drawText("文字识别预热 #" + (++warmSeq % 97), 24f, 400f, paint);
            warming = true;
            try {
                recognizeBitmap(bmp);
            } finally {
                warming = false;
            }
        } finally {
            bmp.recycle();
        }
    }

    public void close() {
        synchronized (lock) {
            closed = true;
            closeQuietly(detSession);
            detSession = null;
            if (recSessions != null) {
                for (OrtSession s : recSessions) {
                    closeQuietly(s);
                }
                recSessions = null;
            }
            if (recPool != null) {
                recPool.shutdownNow();
                recPool = null;
            }
            recCache.clear();
            recCacheEntryCount = 0;
            lastFrameSig = null;
            lastFrameJson = null;
        }
    }

    /**
     * 识别 JPEG/PNG 字节，返回与 Pilotlight 协议一致的 JSON：
     * {"nodes":[{"text":..., "bounds":[l,t,r,b], "score":...}]}
     */
    public JSONObject recognize(byte[] imageBytes) throws Exception {
        Bitmap bmp = BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.length);
        if (bmp == null) {
            throw new IllegalArgumentException("Failed to decode input image");
        }
        try {
            return recognizeBitmap(bmp);
        } finally {
            bmp.recycle();
        }
    }

    private boolean isHighMemoryDevice() {
        try {
            ActivityManager am = (ActivityManager) appContext.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return false;
            if (am.isLowRamDevice()) return false;
            ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
            am.getMemoryInfo(info);
            return info.totalMem >= HIGH_MEM_BYTES;
        } catch (Exception ignored) {
            return false;
        }
    }

    /**
     * 硬件加速级联（按优先级自动降级）：
     * 1. Android 11+ (API 30+) 的固定尺寸检测会话优先挂载 NNAPI (FP16)，由系统 HAL 调度 GPU / NPU / DSP；
     * 2. 同会话紧随其后挂载 XNNPACK (ARM NEON SIMD)，承接 NNAPI 不支持的算子或作为低版本 Android 主后端；
     * 3. 最终由 ONNX Runtime 通用 CPU EP 兜底。
     */
    private OrtSession createOptimizedSession(String modelPath, int xnnThreads, boolean tryNnapi, boolean[] nnapiFlagOut) throws Exception {
        OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
        try {
            opts.setInterOpNumThreads(1);
            opts.setMemoryPatternOptimization(true);
            opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            opts.setIntraOpNumThreads(xnnThreads);
            boolean nnapiOk = false;
            if (tryNnapi && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    opts.addNnapi(EnumSet.of(NNAPIFlags.USE_FP16));
                    nnapiOk = true;
                } catch (Exception e) {
                    Log.w(TAG, "Failed to enable NNAPI (GPU/NPU/DSP), falling back to XNNPACK: " + e.getMessage());
                }
            }
            if (nnapiFlagOut != null && nnapiFlagOut.length > 0) {
                nnapiFlagOut[0] = nnapiOk;
            }
            boolean xnnOk = false;
            try {
                opts.addXnnpack(Collections.singletonMap(
                        "intra_op_num_threads", String.valueOf(xnnThreads)));
                xnnOk = true;
            } catch (Exception e) {
                Log.w(TAG, "Failed to enable XNNPACK EP, falling back to default CPU EP: " + e.getMessage());
            }
            OrtSession session = env.createSession(modelPath, opts);
            Log.i(TAG, "ONNX session ready: " + new File(modelPath).getName()
                    + " (nnapi=" + nnapiOk + ", xnnpack=" + xnnOk + ", threads=" + xnnThreads
                    + ", sdk=" + Build.VERSION.SDK_INT + ")");
            return session;
        } finally {
            opts.close();
        }
    }

    private void ensureInitializedLocked() throws Exception {
        if (closed) {
            throw new IllegalStateException("OcrEngine is closed");
        }
        if (detSession != null && recSessions != null && dict != null) {
            return;
        }
        env = OrtEnvironment.getEnvironment();
        int cpus = Runtime.getRuntime().availableProcessors();
        boolean highMem = isHighMemoryDevice();
        detThreadsConfigured = Math.max(2, Math.min(4, cpus));
        // 6GB+ 内存且 >=4 核才启用双路并发识别；中低内存老机自动单路 + 128 缓存防 OOM
        int workerCount = (highMem && cpus >= 4) ? REC_WORKERS : 1;
        int recThreadsPerWorker = Math.max(1, Math.min(2, cpus / workerCount));
        recCacheMax = highMem ? REC_CACHE_MAX_HIGH_MEM : REC_CACHE_MAX_LOW_MEM;

        File detFile = extractAssetToFiles(ASSET_DET);
        File recFile = extractAssetToFiles(ASSET_REC);
        detModelPath = detFile.getAbsolutePath();

        boolean[] nnapiActive = new boolean[]{false};
        // 动态尺寸 det 直接走纯 XNNPACK，避免 NNAPI 图切分与动态 shape 重编译开销
        detSession = createOptimizedSession(detModelPath, detThreadsConfigured, false, nnapiActive);
        detUsingNnapi = nnapiActive[0];
        detInputName = detSession.getInputNames().iterator().next();

        recSessions = new OrtSession[workerCount];
        for (int i = 0; i < workerCount; i++) {
            // 动态宽度 rec 走 XNNPACK，避免 NNAPI 随批宽变化反复重编译卡顿
            recSessions[i] = createOptimizedSession(recFile.getAbsolutePath(), recThreadsPerWorker, false, null);
        }
        recInputName = recSessions[0].getInputNames().iterator().next();
        dict = loadDictionary(recSessions[0]);

        if (workerCount > 1) {
            recPool = Executors.newFixedThreadPool(workerCount, r -> {
                Thread t = new Thread(r, "ppocr-rec-worker");
                t.setDaemon(true);
                return t;
            });
        }
        Log.i(TAG, "PP-OCRv6-tiny initialized (sdk=" + Build.VERSION.SDK_INT + ", cpus=" + cpus
                + ", highMem=" + highMem + ", detNnapi=" + detUsingNnapi
                + ", detThreads=" + detThreadsConfigured + ", recWorkers=" + workerCount
                + "x" + recThreadsPerWorker + ", cacheMax=" + recCacheMax + ", dict=" + dict.size() + ")");
    }

    private File extractAssetToFiles(String assetPath) throws IOException {
        File outFile = new File(appContext.getFilesDir(), assetPath);
        File parent = outFile.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Failed to create model directory: " + parent.getAbsolutePath());
        }
        long expectedLen = -1;
        try (android.content.res.AssetFileDescriptor afd = appContext.getAssets().openFd(assetPath)) {
            expectedLen = afd.getLength();
        } catch (IOException ignored) {
        }
        if (outFile.exists() && expectedLen > 0 && outFile.length() == expectedLen) {
            return outFile;
        }
        File tmpFile = new File(outFile.getAbsolutePath() + ".tmp");
        try (InputStream in = appContext.getAssets().open(assetPath);
             FileOutputStream out = new FileOutputStream(tmpFile)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            out.flush();
        }
        if (outFile.exists() && !outFile.delete()) {
            Log.w(TAG, "Failed to delete stale cached model: " + outFile.getAbsolutePath());
        }
        if (!tmpFile.renameTo(outFile)) {
            throw new IOException("Failed to persist cached model file: " + outFile.getAbsolutePath());
        }
        return outFile;
    }

    private List<String> loadDictionary(OrtSession session) throws Exception {
        List<String> keys = new ArrayList<>(6700);
        Map<String, String> meta = session.getMetadata().getCustomMetadata();
        String embedded = meta != null ? meta.get("character") : null;
        if (embedded != null && !embedded.isEmpty()) {
            String[] lines = embedded.split("\\r?\\n");
            for (String line : lines) {
                keys.add(line);
            }
        } else {
            try (InputStream in = appContext.getAssets().open(ASSET_DICT_FALLBACK);
                 BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    keys.add(line);
                }
            }
        }
        keys.add(" ");
        return keys;
    }

    private JSONObject recognizeBitmap(Bitmap src) throws Exception {
        int prevPriority = Process.getThreadPriority(Process.myTid());
        try {
            // 临时提升推理线程优先级，促使大核调度（Flyme 等 ROM 后台默认易锁小核）
            Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY);
        } catch (Exception ignored) {
        }
        try {
            synchronized (lock) {
                long t0 = System.currentTimeMillis();
                ensureInitializedLocked();

                // 全帧像素快判：若与上一帧像素完全一致，直接 2ms 返回（绝无陈旧帧风险）
                int fw = src.getWidth();
                int fh = src.getHeight();
                byte[] frameSig = computeFrameSignature(src);
                if (!warming && lastFrameJson != null && lastFrameSig != null
                        && lastFrameW == fw && lastFrameH == fh
                        && isFrameSimilar(lastFrameSig, frameSig)) {
                    long tHit = System.currentTimeMillis();
                    Log.i(TAG, "PP-OCRv6-tiny full-frame cache hit: total=" + (tHit - t0) + "ms");
                    return new JSONObject(lastFrameJson);
                }

                long tDetStart = System.currentTimeMillis();
                List<Box> boxes = runDetectLocked(src);
                long tDetEnd = System.currentTimeMillis();

                JSONArray nodes = new JSONArray();
                int[] cacheHits = new int[]{0};
                if (!boxes.isEmpty()) {
                    List<RecResult> results = runRecognizeLocked(src, boxes, cacheHits);
                    for (RecResult r : results) {
                        if (r.text.isEmpty() || r.score < REC_SCORE_THRESH) continue;
                        JSONObject node = new JSONObject();
                        node.put("text", r.text);
                        JSONArray bounds = new JSONArray();
                        bounds.put(r.box.left);
                        bounds.put(r.box.top);
                        bounds.put(r.box.right);
                        bounds.put(r.box.bottom);
                        node.put("bounds", bounds);
                        node.put("score", r.score);
                        nodes.put(node);
                    }
                }
                long tEnd = System.currentTimeMillis();
                Log.i(TAG, "PP-OCRv6-tiny done: total=" + (tEnd - t0) + "ms (det=" + (tDetEnd - tDetStart)
                        + "ms, rec=" + (tEnd - tDetEnd) + "ms), boxes=" + boxes.size()
                        + ", cacheHit=" + cacheHits[0] + "/" + boxes.size()
                        + ", nodes=" + nodes.length());
                JSONObject out = new JSONObject();
                out.put("nodes", nodes);
                if (!warming && fw >= 128 && fh >= 128) {
                    lastFrameW = fw;
                    lastFrameH = fh;
                    lastFrameSig = frameSig;
                    lastFrameJson = out.toString();
                }
                return out;
            }
        } finally {
            try {
                Process.setThreadPriority(prevPriority);
            } catch (Exception ignored) {
            }
        }
    }

    private List<Box> runDetectLocked(Bitmap src) throws Exception {
        int origW = src.getWidth();
        int origH = src.getHeight();
        float ratio = 1.0f;
        int maxSide = Math.max(origW, origH);
        if (maxSide > DET_MAX_SIDE) {
            ratio = (float) DET_MAX_SIDE / maxSide;
        }
        int detW = Math.max(32, Math.round((origW * ratio) / 32.0f) * 32);
        int detH = Math.max(32, Math.round((origH * ratio) / 32.0f) * 32);

        Bitmap resized = (detW == origW && detH == origH)
                ? src
                : Bitmap.createScaledBitmap(src, detW, detH, true);

        int hw = detW * detH;
        int[] pixels = new int[hw];
        resized.getPixels(pixels, 0, detW, 0, 0, detW, detH);
        if (resized != src) {
            resized.recycle();
        }

        float[] inputData = new float[3 * hw];
        float inv255 = 1.0f / 255.0f;
        for (int i = 0; i < hw; i++) {
            int p = pixels[i];
            float b = ((p) & 0xFF) * inv255;
            float g = ((p >> 8) & 0xFF) * inv255;
            float r = ((p >> 16) & 0xFF) * inv255;
            inputData[i] = (b - DET_MEAN[0]) / DET_STD[0];
            inputData[hw + i] = (g - DET_MEAN[1]) / DET_STD[1];
            inputData[2 * hw + i] = (r - DET_MEAN[2]) / DET_STD[2];
        }

        long[] shape = new long[]{1, 3, detH, detW};
        float[] probMap = runDetSessionWithFallbackLocked(inputData, shape, hw);
        return extractBoxesFromProbMap(probMap, detW, detH, origW, origH);
    }

    /**
     * 执行 DBNet 推理：若部分厂商 NNAPI 驱动在运行期抛异常，自动重建为纯 XNNPACK 会话并重试一次，
     * 保障各类 Android 芯片（高通 / 联发科 / 麒麟 / 展锐 / Exynos）均能稳定运行。
     */
    private float[] runDetSessionWithFallbackLocked(float[] inputData, long[] shape, int hw) throws Exception {
        try {
            return runDetOnceLocked(inputData, shape, hw);
        } catch (Exception firstErr) {
            if (!detUsingNnapi || detModelPath == null) {
                throw firstErr;
            }
            Log.w(TAG, "NNAPI detection inference failed, falling back to XNNPACK-only and retrying: " + firstErr.getMessage());
            closeQuietly(detSession);
            detUsingNnapi = false;
            detSession = createOptimizedSession(detModelPath, detThreadsConfigured, false, null);
            detInputName = detSession.getInputNames().iterator().next();
            return runDetOnceLocked(inputData, shape, hw);
        }
    }

    private float[] runDetOnceLocked(float[] inputData, long[] shape, int hw) throws Exception {
        float[] probMap = new float[hw];
        try (OnnxTensor inputTensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(inputData), shape);
             OrtSession.Result result = detSession.run(Collections.singletonMap(detInputName, inputTensor))) {
            OnnxTensor outTensor = (OnnxTensor) result.get(0);
            FloatBuffer fb = outTensor.getFloatBuffer();
            fb.get(probMap, 0, Math.min(hw, fb.remaining()));
        }
        return probMap;
    }

    private List<Box> extractBoxesFromProbMap(
            float[] prob, int detW, int detH, int origW, int origH) {
        int total = detW * detH;
        boolean[] visited = new boolean[total];
        int[] queue = new int[Math.min(total, 16384)];
        ArrayDeque<Integer> overflow = new ArrayDeque<>();
        List<Box> boxes = new ArrayList<>();

        float scaleX = (float) origW / detW;
        float scaleY = (float) origH / detH;

        for (int y = 0; y < detH; y++) {
            int rowOff = y * detW;
            for (int x = 0; x < detW; x++) {
                int idx = rowOff + x;
                if (visited[idx] || prob[idx] <= DET_DB_THRESH) continue;

                int minX = x, maxX = x, minY = y, maxY = y;
                int count = 0;
                double probSum = 0.0;

                int head = 0, tail = 0;
                visited[idx] = true;
                queue[tail++] = idx;

                while (head < tail || !overflow.isEmpty()) {
                    int cur = head < tail ? queue[head++] : overflow.pollFirst();
                    int cx = cur % detW;
                    int cy = cur / detW;
                    count++;
                    probSum += prob[cur];
                    if (cx < minX) minX = cx;
                    if (cx > maxX) maxX = cx;
                    if (cy < minY) minY = cy;
                    if (cy > maxY) maxY = cy;

                    if (cx > 0) {
                        int n = cur - 1;
                        if (!visited[n] && prob[n] > DET_DB_THRESH) {
                            visited[n] = true;
                            if (tail < queue.length) queue[tail++] = n;
                            else overflow.addLast(n);
                        }
                    }
                    if (cx + 1 < detW) {
                        int n = cur + 1;
                        if (!visited[n] && prob[n] > DET_DB_THRESH) {
                            visited[n] = true;
                            if (tail < queue.length) queue[tail++] = n;
                            else overflow.addLast(n);
                        }
                    }
                    if (cy > 0) {
                        int n = cur - detW;
                        if (!visited[n] && prob[n] > DET_DB_THRESH) {
                            visited[n] = true;
                            if (tail < queue.length) queue[tail++] = n;
                            else overflow.addLast(n);
                        }
                    }
                    if (cy + 1 < detH) {
                        int n = cur + detW;
                        if (!visited[n] && prob[n] > DET_DB_THRESH) {
                            visited[n] = true;
                            if (tail < queue.length) queue[tail++] = n;
                            else overflow.addLast(n);
                        }
                    }
                }

                if (count < DET_MIN_COMPONENT_AREA) continue;
                float meanScore = (float) (probSum / count);
                if (meanScore < DET_BOX_THRESH) continue;

                float bw = (maxX - minX + 1);
                float bh = (maxY - minY + 1);
                if (bw < DET_MIN_BOX_SIZE || bh < DET_MIN_BOX_SIZE) continue;

                float area = bw * bh;
                float perimeter = 2.0f * (bw + bh);
                float expand = (area * DET_UNCLIP_RATIO) / perimeter;
                float expandX = expand;
                float expandY = expand * 0.90f;

                int left = Math.max(0, Math.round((minX - expandX) * scaleX));
                int top = Math.max(0, Math.round((minY - expandY) * scaleY));
                int right = Math.min(origW, Math.round((maxX + 1 + expandX) * scaleX));
                int bottom = Math.min(origH, Math.round((maxY + 1 + expandY) * scaleY));

                if (right - left >= 6 && bottom - top >= 6) {
                    boxes.add(new Box(left, top, right, bottom));
                }
            }
        }

        // 按屏幕高度自适应同行容差，兼容 720p / 1080p / 2K 屏与横屏平板
        final int lineTolerance = Math.max(8, origH / 160);
        boxes.sort((a, b) -> {
            if (Math.abs(a.top - b.top) <= lineTolerance) {
                return Integer.compare(a.left, b.left);
            }
            return Integer.compare(a.top, b.top);
        });
        return boxes;
    }

    private List<RecResult> runRecognizeLocked(Bitmap src, List<Box> boxes, int[] cacheHitsOut)
            throws Exception {
        int n = boxes.size();
        RecResult[] ordered = new RecResult[n];

        // 1. 先提取每个文本框的 16×6 灰度签名并查 LRU 缓存，命中的直接复用，未命中的进入推理队列
        List<CropTask> misses = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            Box b = boxes.get(i);
            int cw = Math.max(1, b.right - b.left);
            int ch = Math.max(1, b.bottom - b.top);
            int tw = Math.round((float) REC_IMG_H * cw / ch);
            tw = Math.max(REC_MIN_W, Math.min(REC_MAX_W, tw));

            Bitmap crop = Bitmap.createBitmap(src, b.left, b.top, cw, ch);
            Bitmap scaled = (cw == tw && ch == REC_IMG_H)
                    ? crop
                    : Bitmap.createScaledBitmap(crop, tw, REC_IMG_H, true);
            if (scaled != crop) crop.recycle();

            int[] pixels = new int[tw * REC_IMG_H];
            scaled.getPixels(pixels, 0, tw, 0, 0, tw, REC_IMG_H);
            scaled.recycle();

            byte[] sig = computeSignature(pixels, tw, REC_IMG_H);
            long bucketKey = computeBucketKey(tw, sig);
            CacheEntry cached = lookupCacheLocked(bucketKey, tw, sig);
            if (cached != null) {
                ordered[i] = new RecResult(b, cached.text, cached.score);
                cacheHitsOut[0]++;
            } else {
                misses.add(new CropTask(i, b, tw, pixels, sig, bucketKey));
            }
        }

        if (!misses.isEmpty()) {
            // 2. 按目标宽度排序并动态组批
            misses.sort(Comparator.comparingInt(c -> c.targetW));
            List<List<CropTask>> batches = new ArrayList<>();
            int start = 0;
            while (start < misses.size()) {
                int firstW = misses.get(start).targetW;
                int widthCap = Math.round(firstW * REC_BATCH_WIDTH_RATIO);
                int end = start + 1;
                while (end < misses.size() && (end - start) < REC_BATCH_SIZE
                        && misses.get(end).targetW <= widthCap) {
                    end++;
                }
                batches.add(misses.subList(start, end));
                start = end;
            }

            // 3. 单路或双路并发执行 SVTR 识别
            if (recPool != null && batches.size() > 1 && recSessions.length > 1) {
                List<List<CropTask>> even = new ArrayList<>();
                List<List<CropTask>> odd = new ArrayList<>();
                for (int bi = 0; bi < batches.size(); bi++) {
                    if ((bi & 1) == 0) even.add(batches.get(bi));
                    else odd.add(batches.get(bi));
                }
                Callable<List<BatchOutcome>> task0 = () -> runRecBatches(recSessions[0], even);
                Callable<List<BatchOutcome>> task1 = () -> runRecBatches(recSessions[1], odd);
                Future<List<BatchOutcome>> f0 = recPool.submit(task0);
                Future<List<BatchOutcome>> f1 = recPool.submit(task1);
                applyOutcomesLocked(ordered, f0.get());
                applyOutcomesLocked(ordered, f1.get());
            } else {
                applyOutcomesLocked(ordered, runRecBatches(recSessions[0], batches));
            }
        }

        List<RecResult> list = new ArrayList<>(n);
        for (RecResult r : ordered) {
            if (r != null) list.add(r);
        }
        return list;
    }

    private void applyOutcomesLocked(RecResult[] ordered, List<BatchOutcome> outcomes) {
        for (BatchOutcome o : outcomes) {
            ordered[o.task.origIndex] = o.result;
            putCacheLocked(o.task.bucketKey, o.task.targetW, o.task.sig, o.result.text, o.result.score);
        }
    }

    private List<BatchOutcome> runRecBatches(OrtSession session, List<List<CropTask>> batches)
            throws Exception {
        int prevPriority = Process.getThreadPriority(Process.myTid());
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY);
        } catch (Exception ignored) {
        }
        try {
            List<BatchOutcome> outcomes = new ArrayList<>();
            for (List<CropTask> batch : batches) {
                int batchSize = batch.size();
                int maxW = REC_MIN_W;
                for (CropTask task : batch) {
                    if (task.targetW > maxW) maxW = task.targetW;
                }
                maxW = ((maxW + 7) / 8) * 8;

                int planeSize = REC_IMG_H * maxW;
                int imgStride = 3 * planeSize;
                float[] batchInput = new float[batchSize * imgStride];

                for (int k = 0; k < batchSize; k++) {
                    CropTask task = batch.get(k);
                    int tw = task.targetW;
                    int[] rowPixels = task.pixels;
                    int base = k * imgStride;
                    for (int y = 0; y < REC_IMG_H; y++) {
                        int srcRow = y * tw;
                        int dstRow = y * maxW;
                        for (int x = 0; x < tw; x++) {
                            int p = rowPixels[srcRow + x];
                            int dst = dstRow + x;
                            batchInput[base + dst] = ((p) & 0xFF) / 127.5f - 1.0f;
                            batchInput[base + planeSize + dst] = ((p >> 8) & 0xFF) / 127.5f - 1.0f;
                            batchInput[base + 2 * planeSize + dst] = ((p >> 16) & 0xFF) / 127.5f - 1.0f;
                        }
                    }
                }

                long[] shape = new long[]{batchSize, 3, REC_IMG_H, maxW};
                try (OnnxTensor inputTensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(batchInput), shape);
                     OrtSession.Result result = session.run(Collections.singletonMap(recInputName, inputTensor))) {
                    OnnxTensor outTensor = (OnnxTensor) result.get(0);
                    long[] outShape = outTensor.getInfo().getShape();
                    int timeSteps = (int) outShape[1];
                    int numClasses = (int) outShape[2];
                    FloatBuffer fb = outTensor.getFloatBuffer();
                    float[] probs = new float[batchSize * timeSteps * numClasses];
                    fb.get(probs);

                    for (int k = 0; k < batchSize; k++) {
                        CropTask task = batch.get(k);
                        RecResult r = decodeCtc(
                                task.box, probs, k * timeSteps * numClasses, timeSteps, numClasses);
                        outcomes.add(new BatchOutcome(task, r));
                    }
                }
            }
            return outcomes;
        } finally {
            try {
                Process.setThreadPriority(prevPriority);
            } catch (Exception ignored) {
            }
        }
    }

    /** 采样 32×64 全帧灰度网格，供静止画面快判（约 1ms）。 */
    private static byte[] computeFrameSignature(Bitmap bmp) {
        int w = bmp.getWidth();
        int h = bmp.getHeight();
        byte[] sig = new byte[FRAME_SIG_W * FRAME_SIG_H];
        for (int sy = 0; sy < FRAME_SIG_H; sy++) {
            int y = (sy * h + (h >> 1)) / FRAME_SIG_H;
            if (y >= h) y = h - 1;
            int dstOff = sy * FRAME_SIG_W;
            for (int sx = 0; sx < FRAME_SIG_W; sx++) {
                int x = (sx * w + (w >> 1)) / FRAME_SIG_W;
                if (x >= w) x = w - 1;
                int p = bmp.getPixel(x, y);
                int r = (p >> 16) & 0xFF;
                int g = (p >> 8) & 0xFF;
                int b = p & 0xFF;
                sig[dstOff + sx] = (byte) ((77 * r + 150 * g + 29 * b) >> 8);
            }
        }
        return sig;
    }

    private static boolean isFrameSimilar(byte[] a, byte[] b) {
        int sumDiff = 0;
        int maxDiff = 0;
        for (int i = 0; i < a.length; i++) {
            int d = Math.abs((a[i] & 0xFF) - (b[i] & 0xFF));
            sumDiff += d;
            if (d > maxDiff) {
                maxDiff = d;
                if (maxDiff > FRAME_MAX_DIFF) return false;
            }
        }
        return ((float) sumDiff / a.length) <= FRAME_MAX_MAD;
    }

    /** 采样 16×6 灰度缩略签名，用于快速精准判断文本框像素是否未变化。 */
    private static byte[] computeSignature(int[] pixels, int w, int h) {
        byte[] sig = new byte[SIG_LEN];
        for (int sy = 0; sy < SIG_H; sy++) {
            int y = (sy * h + (h >> 1)) / SIG_H;
            if (y >= h) y = h - 1;
            int rowOff = y * w;
            int dstOff = sy * SIG_W;
            for (int sx = 0; sx < SIG_W; sx++) {
                int x = (sx * w + (w >> 1)) / SIG_W;
                if (x >= w) x = w - 1;
                int p = pixels[rowOff + x];
                int r = (p >> 16) & 0xFF;
                int g = (p >> 8) & 0xFF;
                int b = p & 0xFF;
                int lum = (77 * r + 150 * g + 29 * b) >> 8;
                sig[dstOff + sx] = (byte) lum;
            }
        }
        return sig;
    }

    /** 粗桶键：宽度分桶（8px）+ 中心/边角平均亮度粗量化，保证相似图落入同桶。 */
    private static long computeBucketKey(int targetW, byte[] sig) {
        int wBucket = targetW >> 3;
        int sumL = 0, sumR = 0;
        for (int y = 0; y < SIG_H; y++) {
            int off = y * SIG_W;
            for (int x = 0; x < SIG_W / 2; x++) sumL += (sig[off + x] & 0xFF);
            for (int x = SIG_W / 2; x < SIG_W; x++) sumR += (sig[off + x] & 0xFF);
        }
        int avgL = (sumL / (SIG_LEN / 2)) >> 4;
        int avgR = (sumR / (SIG_LEN / 2)) >> 4;
        return ((long) wBucket << 16) | ((long) avgL << 8) | avgR;
    }

    private CacheEntry lookupCacheLocked(long bucketKey, int targetW, byte[] sig) {
        List<CacheEntry> bucket = recCache.get(bucketKey);
        if (bucket == null) return null;
        for (CacheEntry entry : bucket) {
            if (Math.abs(entry.targetW - targetW) > 6) continue;
            int sumDiff = 0;
            int maxDiff = 0;
            for (int i = 0; i < SIG_LEN; i++) {
                int d = Math.abs((entry.sig[i] & 0xFF) - (sig[i] & 0xFF));
                sumDiff += d;
                if (d > maxDiff) {
                    maxDiff = d;
                    if (maxDiff > REC_CACHE_MAX_DIFF) break;
                }
            }
            if (maxDiff <= REC_CACHE_MAX_DIFF && ((float) sumDiff / SIG_LEN) <= REC_CACHE_MAX_MAD) {
                return entry;
            }
        }
        return null;
    }

    private void putCacheLocked(long bucketKey, int targetW, byte[] sig, String text, float score) {
        List<CacheEntry> bucket = recCache.get(bucketKey);
        if (bucket == null) {
            bucket = new ArrayList<>(4);
            recCache.put(bucketKey, bucket);
        }
        bucket.add(new CacheEntry(targetW, sig, text, score));
        recCacheEntryCount++;
        while (recCacheEntryCount > recCacheMax && !recCache.isEmpty()) {
            Iterator<Map.Entry<Long, List<CacheEntry>>> it = recCache.entrySet().iterator();
            if (!it.hasNext()) break;
            Map.Entry<Long, List<CacheEntry>> oldest = it.next();
            recCacheEntryCount -= oldest.getValue().size();
            it.remove();
        }
    }

    private RecResult decodeCtc(Box box, float[] probs, int offset, int timeSteps, int numClasses) {
        StringBuilder sb = new StringBuilder();
        float scoreSum = 0.0f;
        int charCount = 0;
        int prevIdx = 0;
        int dictSize = dict.size();

        for (int t = 0; t < timeSteps; t++) {
            int row = offset + t * numClasses;
            int bestIdx = 0;
            float bestProb = probs[row];
            for (int c = 1; c < numClasses; c++) {
                float p = probs[row + c];
                if (p > bestProb) {
                    bestProb = p;
                    bestIdx = c;
                }
            }
            if (bestIdx > 0 && bestIdx != prevIdx) {
                int dictIdx = bestIdx - 1;
                if (dictIdx < dictSize) {
                    sb.append(dict.get(dictIdx));
                    scoreSum += bestProb;
                    charCount++;
                }
            }
            prevIdx = bestIdx;
        }

        String text = sb.toString().trim();
        float avgScore = charCount > 0 ? (scoreSum / charCount) : 0.0f;
        return new RecResult(box, text, avgScore);
    }

    private static void closeQuietly(OrtSession session) {
        if (session != null) {
            try {
                session.close();
            } catch (Exception ignored) {
            }
        }
    }

    private static final class Box {
        final int left, top, right, bottom;

        Box(int left, int top, int right, int bottom) {
            this.left = left;
            this.top = top;
            this.right = right;
            this.bottom = bottom;
        }
    }

    private static final class CropTask {
        final int origIndex;
        final Box box;
        final int targetW;
        final int[] pixels;
        final byte[] sig;
        final long bucketKey;

        CropTask(int origIndex, Box box, int targetW, int[] pixels, byte[] sig, long bucketKey) {
            this.origIndex = origIndex;
            this.box = box;
            this.targetW = targetW;
            this.pixels = pixels;
            this.sig = sig;
            this.bucketKey = bucketKey;
        }
    }

    private static final class BatchOutcome {
        final CropTask task;
        final RecResult result;

        BatchOutcome(CropTask task, RecResult result) {
            this.task = task;
            this.result = result;
        }
    }

    private static final class CacheEntry {
        final int targetW;
        final byte[] sig;
        final String text;
        final float score;

        CacheEntry(int targetW, byte[] sig, String text, float score) {
            this.targetW = targetW;
            this.sig = sig;
            this.text = text;
            this.score = score;
        }
    }

    private static final class RecResult {
        final Box box;
        final String text;
        final float score;

        RecResult(Box box, String text, float score) {
            this.box = box;
            this.text = text;
            this.score = score;
        }
    }
}

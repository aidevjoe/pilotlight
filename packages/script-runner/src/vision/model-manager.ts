import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export type VisionModelId = "icon-detect" | "icon-embed";

export type VisionModelMirror = "hf-mirror" | "huggingface";

export interface VisionModelSpec {
  id: VisionModelId;
  name: string;
  description: string;
  filename: string;
  sidecarFilename?: string;
  approxSizeMb: number;
  repoPath: string;
  sha256?: string;
}

export interface VisionModelStatus {
  id: VisionModelId;
  name: string;
  description: string;
  filename: string;
  approxSizeMb: number;
  installed: boolean;
  source: "runtime" | "assets" | "missing";
  filePath?: string;
  sizeBytes?: number;
  downloading: boolean;
  progress: number;
  error?: string;
}

const MIRROR_HOSTS: Record<VisionModelMirror, string> = {
  "hf-mirror": "https://hf-mirror.com",
  huggingface: "https://huggingface.co",
};

export const BUILTIN_VISION_MODELS: readonly VisionModelSpec[] = [
  {
    id: "icon-detect",
    name: "UI 图标定位模型（OmniParser YOLO ONNX）",
    description:
      "类别无关的移动端/桌面端 UI 图标框检测器，负责定位半透明关闭按钮、返回箭头、浮窗角标等任意图标位置。",
    filename: "omniparser-icon-detect.onnx",
    approxSizeMb: 26,
    repoPath: "/onnx-community/OmniParser-v2.0-icon_detect/resolve/main/onnx/model.onnx",
  },
  {
    id: "icon-embed",
    name: "开放语义图标编码器（MobileCLIP-S0 ONNX）",
    description:
      "提取候选图标视觉向量，用于零样本语义匹配（如 close / back / play）及抗换色/抗缩放的参考图匹配。",
    filename: "mobileclip-s0-vision.onnx",
    sidecarFilename: "mobileclip-s0-prompts.json",
    approxSizeMb: 46,
    repoPath: "/Xenova/mobileclip_s0/resolve/main/onnx/vision_model_quantized.onnx",
  },
] as const;

export interface VisionModelManagerOptions {
  /** 可写持久化模型目录（Docker 中建议放在 PILOT_RUNTIME_DIR/models）。 */
  runtimeModelsDir: string;
  /** 只读预置模型目录（如 PILOT_ASSETS_DIR/models），可选。 */
  assetsModelsDir?: string;
  specs?: readonly VisionModelSpec[];
}

interface DownloadProgressState {
  downloading: boolean;
  progress: number;
  error?: string;
}

export class VisionModelManager {
  readonly runtimeModelsDir: string;
  readonly assetsModelsDir?: string;
  readonly specs: readonly VisionModelSpec[];
  private readonly states = new Map<VisionModelId, DownloadProgressState>();

  constructor(options: VisionModelManagerOptions) {
    this.runtimeModelsDir = path.resolve(options.runtimeModelsDir);
    this.assetsModelsDir = options.assetsModelsDir
      ? path.resolve(options.assetsModelsDir)
      : undefined;
    this.specs = options.specs ?? BUILTIN_VISION_MODELS;
  }

  getSpec(id: VisionModelId): VisionModelSpec | undefined {
    return this.specs.find((s) => s.id === id);
  }

  resolveDownloadUrl(spec: VisionModelSpec, mirror: VisionModelMirror = "hf-mirror"): string {
    return `${MIRROR_HOSTS[mirror]}${spec.repoPath}`;
  }

  resolveModelPath(filename: string): { filePath: string; source: "runtime" | "assets" } | null {
    const runtimePath = path.join(this.runtimeModelsDir, filename);
    if (fs.existsSync(runtimePath)) {
      return { filePath: runtimePath, source: "runtime" };
    }
    if (this.assetsModelsDir) {
      const assetsPath = path.join(this.assetsModelsDir, filename);
      if (fs.existsSync(assetsPath)) {
        return { filePath: assetsPath, source: "assets" };
      }
    }
    return null;
  }

  async listStatus(): Promise<VisionModelStatus[]> {
    const results: VisionModelStatus[] = [];
    for (const spec of this.specs) {
      const resolved = this.resolveModelPath(spec.filename);
      let sizeBytes: number | undefined;
      if (resolved) {
        try {
          const st = await fsp.stat(resolved.filePath);
          sizeBytes = st.size;
        } catch {
          // ignore
        }
      }
      const state = this.states.get(spec.id);
      results.push({
        id: spec.id,
        name: spec.name,
        description: spec.description,
        filename: spec.filename,
        approxSizeMb: spec.approxSizeMb,
        installed: Boolean(resolved && (sizeBytes ?? 0) > 0),
        source: resolved ? resolved.source : "missing",
        filePath: resolved?.filePath,
        sizeBytes,
        downloading: state?.downloading ?? false,
        progress: state?.progress ?? (resolved ? 100 : 0),
        error: state?.error,
      });
    }
    return results;
  }

  async downloadModel(
    id: VisionModelId,
    options: { mirror?: VisionModelMirror; customUrl?: string; expectedSha256?: string } = {},
  ): Promise<VisionModelStatus> {
    const spec = this.getSpec(id);
    if (!spec) {
      throw new Error(`Unknown vision model ID: ${id}`);
    }
    const existing = this.states.get(id);
    if (existing?.downloading) {
      throw new Error(`Model ${id} is already downloading`);
    }

    const mirror = options.mirror ?? "hf-mirror";
    const url = options.customUrl?.trim() || this.resolveDownloadUrl(spec, mirror);
    if (!url || !/^https?:\/\//i.test(url)) {
      throw new Error(`Invalid model download URL: ${url}`);
    }

    await fsp.mkdir(this.runtimeModelsDir, { recursive: true });
    const targetPath = path.join(this.runtimeModelsDir, spec.filename);
    const partPath = `${targetPath}.part-${Date.now()}`;

    this.states.set(id, { downloading: true, progress: 0 });
    try {
      const res = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok || !res.body) {
        throw new Error(`Download failed (HTTP ${res.status}): ${url}`);
      }
      const total = Number(res.headers.get("content-length") ?? 0);
      let received = 0;
      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(partPath);
      const reader = res.body.getReader();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          hash.update(value);
          received += value.byteLength;
          await new Promise<void>((resolve, reject) => {
            if (out.write(value)) resolve();
            else out.once("drain", resolve);
            out.once("error", reject);
          });
          if (total > 0) {
            this.states.set(id, {
              downloading: true,
              progress: Math.min(99, Math.round((received / total) * 100)),
            });
          }
        }
        await new Promise<void>((resolve, reject) => {
          out.end(() => resolve());
          out.once("error", reject);
        });
      } catch (err) {
        out.destroy();
        await fsp.rm(partPath, { force: true }).catch(() => {});
        throw err;
      }

      const expectedSha =
        options.expectedSha256?.trim().toLowerCase() || spec.sha256?.toLowerCase();
      if (expectedSha) {
        const actualSha = hash.digest("hex").toLowerCase();
        if (actualSha !== expectedSha) {
          await fsp.rm(partPath, { force: true }).catch(() => {});
          throw new Error(`Model SHA-256 mismatch: expected ${expectedSha}, got ${actualSha}`);
        }
      }

      await fsp.rename(partPath, targetPath);
      this.states.set(id, { downloading: false, progress: 100 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.states.set(id, { downloading: false, progress: 0, error: msg });
      throw err;
    }

    const all = await this.listStatus();
    const found = all.find((item) => item.id === id);
    if (!found) throw new Error(`Failed to update model status: ${id}`);
    return found;
  }

  async deleteModel(id: VisionModelId): Promise<boolean> {
    const spec = this.getSpec(id);
    if (!spec) return false;
    const runtimePath = path.join(this.runtimeModelsDir, spec.filename);
    if (!fs.existsSync(runtimePath)) return false;
    await fsp.rm(runtimePath, { force: true });
    this.states.delete(id);
    return true;
  }
}

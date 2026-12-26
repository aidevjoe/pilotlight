export interface SharpRawInputOptions {
  raw: {
    width: number;
    height: number;
    channels: 1 | 2 | 3 | 4;
  };
}

export interface SharpColorBackground {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export interface SharpInstanceLike {
  metadata(): Promise<{ width?: number; height?: number }>;
  extract(region: { left: number; top: number; width: number; height: number }): SharpInstanceLike;
  clone(): SharpInstanceLike;
  resize(
    width?: number | null,
    height?: number | null,
    options?: {
      fit?: "contain" | "cover" | "fill" | "inside" | "outside";
      kernel?: string;
      background?: SharpColorBackground;
    },
  ): SharpInstanceLike;
  extend(options: {
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    background?: SharpColorBackground;
  }): SharpInstanceLike;
  ensureAlpha(): SharpInstanceLike;
  flatten(options?: { background?: { r: number; g: number; b: number } }): SharpInstanceLike;
  removeAlpha(): SharpInstanceLike;
  grayscale(): SharpInstanceLike;
  raw(): SharpInstanceLike;
  toBuffer(options: { resolveWithObject: true }): Promise<{
    data: Buffer;
    info: { width: number; height: number; channels: number };
  }>;
}

export type SharpFn = ((
  input: Uint8Array | Buffer,
  options?: SharpRawInputOptions,
) => SharpInstanceLike) & {
  cache?: (options?: boolean) => unknown;
};

const SHARP_MODULE = "sharp";

let sharpLoaderPromise: Promise<SharpFn> | undefined;

/**
 * 懒加载 `sharp` 原生图像处理依赖。
 *
 * 在 Headless 部署（如 `:headless` 镜像或 `--omit=optional` 安装）下不会加载该模块，
 * 且不依赖 `sharp` 的编译期类型定义，保证 `--omit=optional` 源码构建可通过；
 * 仅在脚本显式调用模板找图等视觉 API 时按需导入。
 */
export async function loadSharp(): Promise<SharpFn> {
  if (!sharpLoaderPromise) {
    sharpLoaderPromise = import(SHARP_MODULE)
      .then((mod: Record<string, unknown>) => {
        const sharp = (mod.default ?? mod) as SharpFn;
        // 截图与模板找图均为一次性瞬时图像，关闭 libvips 默认 50 MiB 操作缓存以降低常驻内存；
        // 并发线程数保持 sharp 自身的平台自适应策略。
        sharp.cache?.(false);
        return sharp;
      })
      .catch((err) => {
        sharpLoaderPromise = undefined;
        throw new Error(
          `Failed to load sharp (vision/image-matching APIs are unavailable in headless builds without optional native vision dependencies): ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }
  return sharpLoaderPromise;
}

import type { TextNode } from "@pilot/contracts";
import { nodeCenter } from "./observation.js";
import { type Rng, randFloat } from "./random.js";

export interface HumanLikeConfig {
  thinkMinMs: number;
  thinkMaxMs: number;
  offsetRatio: number;
  offsetMaxPx: number;
  afterClickMinMs: number;
  afterClickMaxMs: number;
  swipeJitterPx: number;
  arcRatio: number;
  steps: number;
  pollMinMs: number;
  pollMaxMs: number;
}

export const DEFAULT_HUMAN_LIKE_CONFIG: HumanLikeConfig = {
  thinkMinMs: 50,
  thinkMaxMs: 150,
  offsetRatio: 0.16,
  offsetMaxPx: 18,
  afterClickMinMs: 80,
  afterClickMaxMs: 250,
  swipeJitterPx: 12,
  arcRatio: 0.02,
  steps: 6,
  pollMinMs: 100,
  pollMaxMs: 300,
};

export function isHumanLikeEnvEnabled(): boolean {
  const raw = (process.env.PILOT_HUMAN_LIKE ?? "1").trim().toLowerCase();
  return !["0", "false", "no"].includes(raw);
}

export class HumanLike {
  readonly cfg: HumanLikeConfig;
  readonly enabled: boolean;
  private readonly rng: Rng;

  constructor(options?: {
    config?: Partial<HumanLikeConfig>;
    enabled?: boolean;
    rng?: Rng;
  }) {
    this.cfg = { ...DEFAULT_HUMAN_LIKE_CONFIG, ...options?.config };
    this.enabled = options?.enabled ?? isHumanLikeEnvEnabled();
    this.rng = options?.rng ?? Math.random;
  }

  jitterDelayMs(baseMs: number, options?: { poll?: boolean }): number {
    if (!this.enabled) {
      return Math.max(0, baseMs);
    }
    if (options?.poll) {
      return randFloat(this.rng, this.cfg.pollMinMs, this.cfg.pollMaxMs);
    }
    return Math.max(0, baseMs * randFloat(this.rng, 0.9, 1.1));
  }

  thinkDelayMs(options?: { poll?: boolean }): number {
    if (!this.enabled) {
      return 0;
    }
    if (options?.poll) {
      return randFloat(this.rng, this.cfg.pollMinMs, this.cfg.pollMaxMs);
    }
    return randFloat(this.rng, this.cfg.thinkMinMs, this.cfg.thinkMaxMs);
  }

  afterClickDelayMs(options?: { poll?: boolean }): number {
    if (!this.enabled) {
      return 0;
    }
    if (options?.poll) {
      return randFloat(this.rng, this.cfg.pollMinMs, this.cfg.pollMaxMs);
    }
    return randFloat(this.rng, this.cfg.afterClickMinMs, this.cfg.afterClickMaxMs);
  }

  /**
   * 纯计算带随机偏移的点击坐标，确保落点严格位于元素内部。
   */
  planClick(node: TextNode): readonly [number, number] {
    const [cx, cy] = nodeCenter(node.bounds);
    if (!this.enabled) {
      return [cx, cy];
    }
    const [left, top, right, bottom] = node.bounds;
    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);

    let dx = Math.trunc(width * this.cfg.offsetRatio * randFloat(this.rng, -1, 1));
    let dy = Math.trunc(height * this.cfg.offsetRatio * randFloat(this.rng, -1, 1));
    dx = Math.max(-this.cfg.offsetMaxPx, Math.min(this.cfg.offsetMaxPx, dx));
    dy = Math.max(-this.cfg.offsetMaxPx, Math.min(this.cfg.offsetMaxPx, dy));

    const minX = Math.min(cx, left + 2);
    const maxX = Math.max(cx, right - 2);
    const minY = Math.min(cy, top + 2);
    const maxY = Math.max(cy, bottom - 2);

    const x = Math.max(minX, Math.min(maxX, cx + dx));
    const y = Math.max(minY, Math.min(maxY, cy + dy));
    return [x, y];
  }

  /**
   * 生成二阶贝塞尔弧线滑动轨迹点集（含起终点随机抖动与轻微弧线）。
   *
   * 轨迹按匀速推进，不使用首尾慢中间快的缓动：
   * 用抬手瞬间的速度判定 fling，缓动会让末段速度趋近 0，手势被判成拖拽，
   * 页面滑到一半弹回。匀速保证抬手速度与滑动均速一致，fling 正常触发。
   */
  bezierSwipe(x1: number, y1: number, x2: number, y2: number): Array<readonly [number, number]> {
    if (!this.enabled) {
      return [
        [Math.round(x1), Math.round(y1)],
        [Math.round(x2), Math.round(y2)],
      ];
    }
    const jitter = this.cfg.swipeJitterPx;
    const sx = x1 + randFloat(this.rng, -jitter, jitter);
    const sy = y1 + randFloat(this.rng, -jitter, jitter);
    const ex = x2 + randFloat(this.rng, -jitter, jitter);
    const ey = y2 + randFloat(this.rng, -jitter, jitter);

    const dx = ex - sx;
    const dy = ey - sy;
    const dist = Math.hypot(dx, dy) || 1;
    const perpX = -dy / dist;
    const perpY = dx / dist;
    const offset = dist * this.cfg.arcRatio * randFloat(this.rng, -1, 1);

    const ctrlX = (sx + ex) / 2 + perpX * offset;
    const ctrlY = (sy + ey) / 2 + perpY * offset;

    const steps = Math.max(2, this.cfg.steps);
    const points: Array<readonly [number, number]> = [];
    for (let i = 0; i <= steps; i++) {
      // 匀速推进：末段不能减速，否则 H5 按抬手速度判 fling 时会当成拖拽而弹回。
      const t = i / steps;
      const u = 1 - t;
      const px = u * u * sx + 2 * u * t * ctrlX + t * t * ex;
      const py = u * u * sy + 2 * u * t * ctrlY + t * t * ey;
      points.push([Math.round(px), Math.round(py)]);
    }
    return points;
  }
}

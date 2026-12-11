import { type TargetKind, ValidationError } from "@pilot/contracts";
import type { TargetRuntime } from "./types.js";

/**
 * 执行目标运行时注册表：按 TargetKind（"headless" | "device"）分派生命周期、并发与能力装配。
 * 在 PILOT_MODE=headless 下仅注册 HeadlessTargetRuntime，物理设备运行时完全不加载。
 */
export class TargetRuntimeRegistry {
  private readonly runtimes = new Map<TargetKind, TargetRuntime>();

  register(runtime: TargetRuntime): this {
    this.runtimes.set(runtime.kind, runtime);
    return this;
  }

  get(kind: TargetKind): TargetRuntime | undefined {
    return this.runtimes.get(kind);
  }

  has(kind: TargetKind): boolean {
    return this.runtimes.has(kind);
  }

  require(kind: TargetKind): TargetRuntime {
    const runtime = this.runtimes.get(kind);
    if (!runtime) {
      throw new ValidationError(
        kind === "device"
          ? "Device execution runtime is not available in headless mode"
          : `Execution runtime is not registered for target kind: ${kind}`,
      );
    }
    return runtime;
  }

  list(): TargetRuntime[] {
    return Array.from(this.runtimes.values());
  }
}

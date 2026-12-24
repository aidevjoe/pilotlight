export const SW_UPDATE_EVENT = "pilot:sw-update";
const SW_BUILD_META_NAME = "pilotlight-build";
const SW_UPDATE_THROTTLE_MS = 5 * 60 * 1000;
const WORKER_BUILD_QUERY_TIMEOUT_MS = 1500;

let activeRegistration: ServiceWorkerRegistration | null = null;
let reloadingForUpdate = false;

export function readPageBuildId(doc: Document | undefined = globalThis.document): string {
  if (!doc) return "";
  return (
    doc.querySelector(`meta[name="${SW_BUILD_META_NAME}"]`)?.getAttribute("content")?.trim() ?? ""
  );
}

export interface WorkerMessenger {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export function queryWorkerBuildId(
  worker: WorkerMessenger,
  timeoutMs = WORKER_BUILD_QUERY_TIMEOUT_MS,
): Promise<string | null> {
  if (typeof MessageChannel === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      channel.port1.onmessage = null;
      channel.port1.close();
      resolve(val);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    channel.port1.onmessage = (ev: MessageEvent) => {
      const build =
        ev.data && typeof ev.data === "object" && typeof ev.data.build === "string"
          ? ev.data.build.trim()
          : "";
      finish(build || null);
    };
    try {
      worker.postMessage({ type: "pilotlight:get-build" }, [channel.port2]);
    } catch {
      finish(null);
    }
  });
}

/**
 * 判断候选 Service Worker 是否确实属于比当前页面更新的构建：
 * 1. 若页面与候选 SW 均有构建指纹且一致：首次安装忽略，已有旧 controller 时静默激活，绝不误弹「立即刷新」；
 * 2. 若页面与候选 SW 构建指纹不同：即使当前标签页始于首次安装，也属于真实新版本，通知用户刷新；
 * 3. 若缺失任一构建指纹（兼容旧版 SW）：仅在页面启动时已有旧 controller 的情况下通知更新。
 */
export async function handleCandidateServiceWorker(
  worker: WorkerMessenger,
  options: {
    hadControllerAtBoot: boolean;
    pageBuildId?: string;
    onUpdateAvailable?: () => void;
    queryTimeoutMs?: number;
  },
): Promise<"ignored-first-install" | "silent-activated-same-build" | "update-available"> {
  const pageBuild = (options.pageBuildId ?? readPageBuildId()).trim();
  const swBuild = await queryWorkerBuildId(worker, options.queryTimeoutMs);

  if (pageBuild && swBuild) {
    if (swBuild === pageBuild) {
      if (!options.hadControllerAtBoot) {
        return "ignored-first-install";
      }
      try {
        worker.postMessage({ type: "pilotlight:skip-waiting" });
      } catch {
        // Ignore postMessage failure if worker is already activating
      }
      return "silent-activated-same-build";
    }
  } else if (!options.hadControllerAtBoot) {
    return "ignored-first-install";
  }

  if (options.onUpdateAvailable) {
    options.onUpdateAvailable();
  } else {
    window.dispatchEvent(new CustomEvent(SW_UPDATE_EVENT));
  }
  return "update-available";
}

/** 激活待命的新 Service Worker 并刷新页面（若无待命 worker 则直接刷新）。 */
export function applyPendingSwUpdate(): void {
  if (reloadingForUpdate) return;
  const waiting = activeRegistration?.waiting;
  if (!waiting || typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    window.location.reload();
    return;
  }
  reloadingForUpdate = true;
  const fallbackTimer = window.setTimeout(() => {
    window.location.reload();
  }, 600);
  navigator.serviceWorker.addEventListener(
    "controllerchange",
    () => {
      window.clearTimeout(fallbackTimer);
      window.location.reload();
    },
    { once: true },
  );
  try {
    waiting.postMessage({ type: "pilotlight:skip-waiting" });
  } catch {
    window.clearTimeout(fallbackTimer);
    window.location.reload();
  }
}

export function registerAppServiceWorker(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const hadControllerAtBoot = Boolean(navigator.serviceWorker.controller);

  void navigator.serviceWorker
    .register("/sw.js")
    .then((registration) => {
      activeRegistration = registration;

      if (registration.waiting) {
        void handleCandidateServiceWorker(registration.waiting, { hadControllerAtBoot });
      }

      registration.addEventListener("updatefound", () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener("statechange", () => {
          if (installing.state === "installed") {
            void handleCandidateServiceWorker(installing, { hadControllerAtBoot });
          }
        });
      });

      // Standalone PWA 切回前台时节流检查新版本，避免长期驻留后台感知不到更新
      let lastUpdateCheckAt = Date.now();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        const now = Date.now();
        if (now - lastUpdateCheckAt < SW_UPDATE_THROTTLE_MS) return;
        lastUpdateCheckAt = now;
        void registration.update().catch(() => {});
      });
    })
    .catch(() => {
      // Ignore service worker registration failures in restricted environments
    });
}

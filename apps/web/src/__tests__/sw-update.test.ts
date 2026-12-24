// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { handleCandidateServiceWorker } from "../lib/sw-update.js";

function createFakeWorker(buildId: string) {
  const messages: unknown[] = [];
  return {
    messages,
    postMessage(msg: unknown, transfer?: Transferable[]) {
      messages.push(msg);
      if (
        msg &&
        typeof msg === "object" &&
        "type" in msg &&
        msg.type === "pilotlight:get-build" &&
        transfer?.[0] &&
        "postMessage" in transfer[0]
      ) {
        (transfer[0] as MessagePort).postMessage({ build: buildId });
      }
    },
  };
}

describe("Service Worker update guard", () => {
  it("never notifies update banner on first-ever service worker install", async () => {
    const worker = createFakeWorker("0.15.1-aaa111");
    const onUpdate = vi.fn();

    const outcome = await handleCandidateServiceWorker(worker, {
      hadControllerAtBoot: false,
      pageBuildId: "0.15.1-aaa111",
      onUpdateAvailable: onUpdate,
    });

    expect(outcome).toBe("ignored-first-install");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("silently activates waiting worker without banner when page already runs the same build", async () => {
    const worker = createFakeWorker("0.15.1-same123456");
    const onUpdate = vi.fn();

    const outcome = await handleCandidateServiceWorker(worker, {
      hadControllerAtBoot: true,
      pageBuildId: "0.15.1-same123456",
      onUpdateAvailable: onUpdate,
    });

    expect(outcome).toBe("silent-activated-same-build");
    expect(onUpdate).not.toHaveBeenCalled();
    expect(worker.messages).toContainEqual({ type: "pilotlight:skip-waiting" });
  });

  it("notifies update banner when an older controlled page sees a newer worker build", async () => {
    const worker = createFakeWorker("0.15.1-new9999999");
    const onUpdate = vi.fn();

    const outcome = await handleCandidateServiceWorker(worker, {
      hadControllerAtBoot: true,
      pageBuildId: "0.15.1-old1111111",
      onUpdateAvailable: onUpdate,
    });

    expect(outcome).toBe("update-available");
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(worker.messages).not.toContainEqual({ type: "pilotlight:skip-waiting" });
  });

  it("notifies update banner on a long-lived first-install tab when a genuinely newer build arrives later", async () => {
    const worker = createFakeWorker("0.15.1-new9999999");
    const onUpdate = vi.fn();

    const outcome = await handleCandidateServiceWorker(worker, {
      hadControllerAtBoot: false,
      pageBuildId: "0.15.1-old1111111",
      onUpdateAvailable: onUpdate,
    });

    expect(outcome).toBe("update-available");
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });
});

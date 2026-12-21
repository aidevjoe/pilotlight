import { ScrcpyDecodeSession, type ScrcpyEngineOutEvent } from "./scrcpy-engine.js";

type WorkerInMessage =
  | { type: "init"; wsUrl: string; canvas: OffscreenCanvas }
  | { type: "send_json"; payload: Record<string, unknown> }
  | { type: "send_bin"; data: ArrayBuffer }
  | { type: "foreground" }
  | { type: "stop" };

let session: ScrcpyDecodeSession | undefined;

self.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  if (msg.type === "init") {
    session?.stop();
    session = new ScrcpyDecodeSession(
      msg.wsUrl,
      msg.canvas,
      (out: ScrcpyEngineOutEvent) => {
        self.postMessage(out);
      },
      "unsupported_worker_webcodecs",
    );
    session.start();
  } else if (msg.type === "send_json") {
    session?.sendJson(msg.payload);
  } else if (msg.type === "send_bin") {
    session?.sendBinary(msg.data);
  } else if (msg.type === "foreground") {
    session?.handleForeground();
  } else if (msg.type === "stop") {
    if (session) {
      session.stop();
      session = undefined;
    } else {
      self.postMessage({ type: "stopped" } satisfies ScrcpyEngineOutEvent);
    }
  }
};

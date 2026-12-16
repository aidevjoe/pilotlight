export const VALID_PERMISSIONS = new Set([
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
  "kv.rw",
  "env.read",
  "env.status",
  "env.write",
  "notify.send",
  "http.outbound",
  "ai.invoke",
  "ssh.exec",
]);

export const VALID_PLATFORMS = new Set(["android", "ios", "headless"]);

export const VALID_MODES = new Set(["manual", "queue", "cooldown", "hybrid"]);

export const STRICT_SEMVER_RE =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export const SHA256_RE = /^[a-f0-9]{64}$/i;

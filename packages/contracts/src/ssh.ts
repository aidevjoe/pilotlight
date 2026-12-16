import { maskAiApiKey, SECRET_MASK_DOTS } from "./ai.js";

export const SSH_AUTH_TYPES = ["privateKey", "password"] as const;
export type SshAuthType = (typeof SSH_AUTH_TYPES)[number];

export const SSH_ACCESS_MODES = ["all", "allowlist"] as const;
export type SshAccessMode = (typeof SSH_ACCESS_MODES)[number];

export const DEFAULT_SSH_PORT = 22;
export const DEFAULT_SSH_TIMEOUT_MS = 60_000;
export const MIN_SSH_TIMEOUT_MS = 1_000;
export const MAX_SSH_TIMEOUT_MS = 3_600_000;

export interface SshProfileRecord {
  profileId: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: SshAuthType;
  /** Private key PEM (for `privateKey`) or password (for `password`). */
  secret: string;
  /** Optional private key passphrase. */
  passphrase: string;
  /** Optional pinned server host key SHA-256 fingerprint (e.g. `SHA256:...`). */
  hostKeyFingerprint: string;
  defaultTimeoutMs: number;
  accessMode: SshAccessMode;
  /** Allowed script IDs when `accessMode === "allowlist"`. */
  allowedScripts: string[];
  enabled: boolean;
  remark: string;
  lastTestAt?: number;
  lastTestOk?: boolean;
  lastTestError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SshProfilePublicView extends Omit<SshProfileRecord, "secret" | "passphrase"> {
  hasSecret: boolean;
  hasPassphrase: boolean;
  secretMasked?: string;
  passphraseMasked?: string;
}

export interface SshProfileTestResult {
  ok: boolean;
  durationMs: number;
  fingerprint?: string;
  fingerprintTrusted?: boolean;
  error?: string;
  errorCode?: string;
}

export function maskSshSecret(secret: string, authType: SshAuthType): string | undefined {
  const trimmed = secret.trim();
  if (!trimmed) return undefined;
  if (authType === "privateKey") {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const first = lines[0] ?? "";
    const last = lines[lines.length - 1] ?? "";
    if (lines.length >= 2 && first.startsWith("-----BEGIN") && last.startsWith("-----END")) {
      return `${first}\n••••••••••••\n${last}`;
    }
  }
  return maskAiApiKey(trimmed);
}

export function maskSshPassphrase(passphrase: string): string | undefined {
  if (!passphrase) return undefined;
  if (passphrase.length <= 8) return SECRET_MASK_DOTS;
  return `${passphrase.slice(0, 2)}${SECRET_MASK_DOTS}${passphrase.slice(-2)}`;
}

export function toSshProfilePublicView(record: SshProfileRecord): SshProfilePublicView {
  const { secret, passphrase, ...rest } = record;
  const secretMasked = maskSshSecret(secret, record.authType);
  const passphraseMasked = maskSshPassphrase(passphrase);
  return {
    ...rest,
    hasSecret: secret.trim().length > 0,
    hasPassphrase: passphrase.length > 0,
    ...(secretMasked ? { secretMasked } : {}),
    ...(passphraseMasked ? { passphraseMasked } : {}),
  };
}

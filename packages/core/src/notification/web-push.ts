import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";

const DEFAULT_RECORD_SIZE = 4096;
const DEFAULT_VAPID_TTL_SEC = 12 * 60 * 60;
const DEFAULT_PUSH_TTL_SEC = 24 * 60 * 60;
const DEFAULT_PUSH_TIMEOUT_MS = 10_000;

export function toBase64Url(buf: Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function fromBase64Url(input: string): Buffer {
  const clean = input.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  return Buffer.from(clean + pad, "base64");
}

function pad32(buf: Buffer): Buffer {
  if (buf.length === 32) return buf;
  if (buf.length > 32) return buf.subarray(buf.length - 32);
  const out = Buffer.alloc(32);
  buf.copy(out, 32 - buf.length);
  return out;
}

/** 生成 P-256 VAPID 密钥对（raw base64url 格式，符合 RFC 8292）。 */
export function generateVapidKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const pubJwk = publicKey.export({ format: "jwk" }) as { x?: string; y?: string };
  const privJwk = privateKey.export({ format: "jwk" }) as { d?: string };
  if (!pubJwk.x || !pubJwk.y || !privJwk.d) {
    throw new Error("Failed to export P-256 VAPID JWK coordinates");
  }
  const x = pad32(fromBase64Url(pubJwk.x));
  const y = pad32(fromBase64Url(pubJwk.y));
  const d = pad32(fromBase64Url(privJwk.d));
  const uncompressedPublic = Buffer.concat([Buffer.from([0x04]), x, y]);
  return {
    publicKey: toBase64Url(uncompressedPublic),
    privateKey: toBase64Url(d),
  };
}

/** 构建 RFC 8292 VAPID Authorization 头（`vapid t=<JWT>, k=<publicKey>`）。 */
export function buildVapidAuthorizationHeader(input: {
  endpoint: string;
  subject: string;
  publicKey: string;
  privateKey: string;
  nowSec?: number;
  ttlSec?: number;
}): string {
  const parsed = new URL(input.endpoint);
  const aud = parsed.origin;
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const ttlSec = Math.max(60, Math.min(24 * 60 * 60, input.ttlSec ?? DEFAULT_VAPID_TTL_SEC));
  const sub = input.subject.trim();
  if (!sub.startsWith("mailto:") && !sub.startsWith("https://")) {
    throw new Error("VAPID subject must start with mailto: or https://");
  }

  const rawPub = fromBase64Url(input.publicKey);
  if (rawPub.length !== 65 || rawPub[0] !== 0x04) {
    throw new Error("Invalid VAPID public key (expected 65-byte uncompressed P-256 point)");
  }
  const rawPriv = pad32(fromBase64Url(input.privateKey));

  const keyObject = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: toBase64Url(rawPub.subarray(1, 33)),
      y: toBase64Url(rawPub.subarray(33, 65)),
      d: toBase64Url(rawPriv),
    },
    format: "jwk",
  });

  const headerB64 = toBase64Url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" }), "utf8"));
  const claimsB64 = toBase64Url(
    Buffer.from(
      JSON.stringify({
        aud,
        exp: nowSec + ttlSec,
        sub,
      }),
      "utf8",
    ),
  );
  const signingInput = `${headerB64}.${claimsB64}`;
  const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: keyObject,
    dsaEncoding: "ieee-p1363",
  });

  return `vapid t=${signingInput}.${toBase64Url(signature)}, k=${input.publicKey}`;
}

export interface EncryptWebPushOptions {
  payload: Uint8Array | string;
  userPublicKey: string;
  userAuth: string;
  /** 可选固定临时私钥（32 字节），用于 RFC 8291 测试向量单测。 */
  serverPrivateKey?: Uint8Array;
  /** 可选固定 16 字节 salt，用于 RFC 8291 测试向量单测。 */
  salt?: Uint8Array;
  recordSize?: number;
}

/** 按 RFC 8291 (`aes128gcm`) 加密 Web Push 消息体。 */
export function encryptWebPushPayload(options: EncryptWebPushOptions): Buffer {
  const payloadBuf =
    typeof options.payload === "string"
      ? Buffer.from(options.payload, "utf8")
      : Buffer.from(options.payload);

  const uaPublic = fromBase64Url(options.userPublicKey);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh public key");
  }
  const authSecret = fromBase64Url(options.userAuth);
  if (authSecret.length !== 16) {
    throw new Error("Invalid subscription auth secret (expected 16 bytes)");
  }

  const ecdh = createECDH("prime256v1");
  if (options.serverPrivateKey) {
    ecdh.setPrivateKey(Buffer.from(options.serverPrivateKey));
  } else {
    ecdh.generateKeys();
  }
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);

  const salt = options.salt ? Buffer.from(options.salt) : randomBytes(16);
  if (salt.length !== 16) {
    throw new Error("Salt must be 16 bytes");
  }

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "ascii"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "ascii"), 16),
  );
  const nonce = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "ascii"), 12),
  );

  // 末尾追加 0x02 记录结束分隔符（RFC 8188 Section 2）
  const paddedPlaintext = Buffer.concat([payloadBuf, Buffer.from([0x02])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(paddedPlaintext),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const recordSize = options.recordSize ?? DEFAULT_RECORD_SIZE;
  const maxPayloadBytes = recordSize - 17;
  if (payloadBuf.byteLength > maxPayloadBytes) {
    throw new Error(
      `Web Push payload (${payloadBuf.byteLength} bytes) exceeds RFC 8188 single-record limit (${maxPayloadBytes} bytes)`,
    );
  }
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext]);
}

export interface SendWebPushResult {
  ok: boolean;
  status: number;
  /** `true` 表示推送服务返回 404/410，订阅已失效，应从数据库清理。 */
  gone: boolean;
  error?: string;
}

export async function sendWebPushNotification(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  payload: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  ttlSec?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  topic?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<SendWebPushResult> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const encrypted = encryptWebPushPayload({
    payload: input.payload,
    userPublicKey: input.p256dh,
    userAuth: input.auth,
  });
  const authorization = buildVapidAuthorizationHeader({
    endpoint: input.endpoint,
    subject: input.vapidSubject,
    publicKey: input.vapidPublicKey,
    privateKey: input.vapidPrivateKey,
  });

  const headers: Record<string, string> = {
    Authorization: authorization,
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(input.ttlSec ?? DEFAULT_PUSH_TTL_SEC),
    Urgency: input.urgency ?? "normal",
  };
  if (input.topic) {
    headers.Topic = input.topic.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_PUSH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(input.endpoint, {
      method: "POST",
      headers,
      body: new Uint8Array(encrypted),
      signal: controller.signal,
    });
    if (res.ok) {
      return { ok: true, status: res.status, gone: false };
    }
    const text = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      gone: res.status === 404 || res.status === 410,
      error: `Push HTTP ${res.status}${text ? `: ${text.slice(0, 160)}` : ""}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      gone: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

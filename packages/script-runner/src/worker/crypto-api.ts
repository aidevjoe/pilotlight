import crypto from "node:crypto";
import type {
  AesAlgorithm,
  AesDecryptOptions,
  AesEncryptOptions,
  CryptoEncoding,
  CryptoHashAlgorithm,
  RsaEncryptOptions,
  ScriptCryptoApi,
} from "@pilot/script-sdk";

function toBuf(input: string | Uint8Array): Buffer {
  return input instanceof Uint8Array
    ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
    : Buffer.from(input, "utf8");
}

function resolveAesAlg(keyBuf: Buffer, alg?: AesAlgorithm): AesAlgorithm {
  if (alg) return alg;
  if (keyBuf.byteLength === 16) return "aes-128-cbc";
  if (keyBuf.byteLength === 32) return "aes-256-cbc";
  throw new Error(
    `AES key must be 16 or 32 bytes when algorithm is omitted (got ${keyBuf.byteLength})`,
  );
}

export function createCryptoApi(): ScriptCryptoApi {
  const digest = (
    alg: CryptoHashAlgorithm,
    data: string | Uint8Array,
    encoding: CryptoEncoding = "hex",
  ) => crypto.createHash(alg).update(toBuf(data)).digest(encoding);

  return {
    md5: (data, encoding = "hex") => digest("md5", data, encoding),
    sha1: (data, encoding = "hex") => digest("sha1", data, encoding),
    sha256: (data, encoding = "hex") => digest("sha256", data, encoding),
    sha512: (data, encoding = "hex") => digest("sha512", data, encoding),
    hmac: (algorithm, key, data, encoding = "hex") =>
      crypto.createHmac(algorithm, toBuf(key)).update(toBuf(data)).digest(encoding),
    aesEncrypt: (plaintext, key, options?: AesEncryptOptions) => {
      const keyBuf = toBuf(key);
      const alg = resolveAesAlg(keyBuf, options?.algorithm);
      const outEnc = options?.outputEncoding ?? "base64";
      const isEcb = alg.endsWith("-ecb");
      const isGcm = alg.endsWith("-gcm");
      const ivBuf = isEcb
        ? null
        : options?.iv !== undefined
          ? toBuf(options.iv)
          : crypto.randomBytes(isGcm ? 12 : 16);
      const cipher = crypto.createCipheriv(alg, keyBuf, ivBuf);
      const encrypted = Buffer.concat([cipher.update(toBuf(plaintext)), cipher.final()]);
      const res: { ciphertext: string; iv?: string; authTag?: string } = {
        ciphertext: encrypted.toString(outEnc),
      };
      if (ivBuf) {
        res.iv = ivBuf.toString(outEnc);
      }
      if (isGcm) {
        res.authTag = (cipher as crypto.CipherGCM).getAuthTag().toString(outEnc);
      }
      return res;
    },
    aesDecrypt: (ciphertext, key, options?: AesDecryptOptions) => {
      const keyBuf = toBuf(key);
      const alg = resolveAesAlg(keyBuf, options?.algorithm);
      const inEnc = options?.inputEncoding ?? "base64";
      const isEcb = alg.endsWith("-ecb");
      const isGcm = alg.endsWith("-gcm");
      const ivBuf = isEcb
        ? null
        : options?.iv !== undefined
          ? options.iv instanceof Uint8Array
            ? Buffer.from(options.iv.buffer, options.iv.byteOffset, options.iv.byteLength)
            : Buffer.from(options.iv, inEnc)
          : null;
      if (!isEcb && !ivBuf) {
        throw new Error(`IV is required for ${alg} decryption`);
      }
      const decipher = crypto.createDecipheriv(alg, keyBuf, ivBuf);
      if (isGcm) {
        if (!options?.authTag) {
          throw new Error(`authTag is required for ${alg} decryption`);
        }
        const tagBuf =
          options.authTag instanceof Uint8Array
            ? Buffer.from(
                options.authTag.buffer,
                options.authTag.byteOffset,
                options.authTag.byteLength,
              )
            : Buffer.from(options.authTag, inEnc);
        (decipher as crypto.DecipherGCM).setAuthTag(tagBuf);
      }
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(ciphertext, inEnc)),
        decipher.final(),
      ]);
      return decrypted.toString("utf8");
    },
    rsaEncrypt: (plaintext, publicKeyPem, options?: RsaEncryptOptions) => {
      const padding =
        options?.padding === "pkcs1"
          ? crypto.constants.RSA_PKCS1_PADDING
          : crypto.constants.RSA_PKCS1_OAEP_PADDING;
      const encrypted = crypto.publicEncrypt(
        {
          key: publicKeyPem,
          padding,
          ...(padding === crypto.constants.RSA_PKCS1_OAEP_PADDING
            ? { oaepHash: options?.oaepHash ?? "sha256" }
            : {}),
        },
        toBuf(plaintext),
      );
      return encrypted.toString(options?.outputEncoding ?? "base64");
    },
    randomUUID: () => crypto.randomUUID(),
    randomBytes: (size: number, encoding: CryptoEncoding = "hex") => {
      const safeSize = Math.max(1, Math.min(4096, Math.floor(size)));
      return crypto.randomBytes(safeSize).toString(encoding);
    },
  };
}

import {
  type DecodedReplayClip,
  REPLAY_CLIP_FRAME_CONFIG,
  REPLAY_CLIP_FRAME_KEY,
} from "@pilot/contracts";
import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { extractAvcCodecFromConfig, extractHevcCodecFromConfig } from "./scrcpy-codec.js";

/** 将 Annex-B（0x000001 / 0x00000001 起始码）拆分为纯 NAL 单元数组。 */
export function splitAnnexBNals(data: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  const starts: Array<{ start: number; codeLen: number }> = [];
  for (let i = 0; i + 2 < data.byteLength; i++) {
    if (data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) {
        starts.push({ start: i, codeLen: 3 });
        i += 2;
      } else if (i + 3 < data.byteLength && data[i + 2] === 0 && data[i + 3] === 1) {
        starts.push({ start: i, codeLen: 4 });
        i += 3;
      }
    }
  }
  if (starts.length === 0) {
    return data.byteLength > 0 ? [data] : [];
  }
  for (let i = 0; i < starts.length; i++) {
    const cur = starts[i];
    if (!cur) continue;
    const bodyStart = cur.start + cur.codeLen;
    const nextStart = starts[i + 1]?.start ?? data.byteLength;
    if (nextStart > bodyStart) {
      nals.push(data.subarray(bodyStart, nextStart));
    }
  }
  return nals;
}

/** 将 Annex-B 帧转为 MP4 所需的 4 字节大端长度前缀（AVCC / HVCC）格式，并过滤重复参数集 NAL。 */
export function annexBToLengthPrefixed(data: Uint8Array, codec: "h264" | "h265"): Uint8Array {
  const nals = splitAnnexBNals(data).filter((nal) => {
    const b0 = nal[0];
    if (b0 === undefined) return false;
    if (codec === "h264") {
      const t = b0 & 0x1f;
      return t !== 7 && t !== 8;
    }
    const t = (b0 >> 1) & 0x3f;
    return t !== 32 && t !== 33 && t !== 34;
  });
  let total = 0;
  for (const nal of nals) {
    total += 4 + nal.byteLength;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  let off = 0;
  for (const nal of nals) {
    view.setUint32(off, nal.byteLength, false);
    off += 4;
    out.set(nal, off);
    off += nal.byteLength;
  }
  return out;
}

/** 从 H.264 Annex-B config 构造 ISO BMFF `avcC` description 字节。 */
export function buildAvcDecoderDescription(config: Uint8Array): Uint8Array | undefined {
  const nals = splitAnnexBNals(config);
  const spsList = nals.filter((n) => n.byteLength >= 4 && ((n[0] ?? 0) & 0x1f) === 7);
  const ppsList = nals.filter((n) => n.byteLength >= 1 && ((n[0] ?? 0) & 0x1f) === 8);
  const firstSps = spsList[0];
  if (!firstSps) return undefined;

  let size = 7;
  for (const s of spsList) size += 2 + s.byteLength;
  for (const p of ppsList) size += 2 + p.byteLength;

  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out[0] = 1; // configurationVersion
  out[1] = firstSps[1] ?? 0x64;
  out[2] = firstSps[2] ?? 0x00;
  out[3] = firstSps[3] ?? 0x20;
  out[4] = 0xff; // 4-byte NALU lengthSizeMinusOne=3
  out[5] = 0xe0 | (spsList.length & 0x1f);
  let off = 6;
  for (const s of spsList) {
    view.setUint16(off, s.byteLength, false);
    off += 2;
    out.set(s, off);
    off += s.byteLength;
  }
  out[off++] = ppsList.length & 0xff;
  for (const p of ppsList) {
    view.setUint16(off, p.byteLength, false);
    off += 2;
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

/** 从 H.265 Annex-B config 构造 ISO BMFF `hvcC` description 字节。 */
export function buildHevcDecoderDescription(config: Uint8Array): Uint8Array | undefined {
  const nals = splitAnnexBNals(config);
  const vps = nals.filter((n) => n.byteLength >= 2 && (((n[0] ?? 0) >> 1) & 0x3f) === 32);
  const sps = nals.filter((n) => n.byteLength >= 2 && (((n[0] ?? 0) >> 1) & 0x3f) === 33);
  const pps = nals.filter((n) => n.byteLength >= 2 && (((n[0] ?? 0) >> 1) & 0x3f) === 34);
  if (sps.length === 0) return undefined;

  const arrays: Array<{ type: number; list: Uint8Array[] }> = [];
  if (vps.length > 0) arrays.push({ type: 32, list: vps });
  arrays.push({ type: 33, list: sps });
  if (pps.length > 0) arrays.push({ type: 34, list: pps });

  let size = 23;
  for (const arr of arrays) {
    size += 3;
    for (const n of arr.list) size += 2 + n.byteLength;
  }
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out[0] = 1; // configurationVersion
  // general_profile_space(0) | tier(0) | profile_idc(1=Main)
  out[1] = 0x01;
  out[2] = 0x60; // profile_compatibility_flags
  out[12] = 93; // general_level_idc (3.1)
  out[13] = 0xf0;
  out[15] = 0xfc;
  out[16] = 0xfd; // chromaFormat = 4:2:0
  out[17] = 0xf8; // bitDepthLumaMinus8 = 0
  out[18] = 0xf8; // bitDepthChromaMinus8 = 0
  out[21] = 0x0f; // lengthSizeMinusOne = 3 (4-byte NAL length)
  out[22] = arrays.length;

  let off = 23;
  for (const arr of arrays) {
    out[off++] = 0x80 | (arr.type & 0x3f);
    view.setUint16(off, arr.list.length, false);
    off += 2;
    for (const n of arr.list) {
      view.setUint16(off, n.byteLength, false);
      off += 2;
      out.set(n, off);
      off += n.byteLength;
    }
  }
  return out;
}

/**
 * 纯前端零转码 MP4 封装器：
 * 直接接收 H.264 / H.265 裸流（以及可选 Opus 音频包），输出标准可播放 `.mp4` Blob。
 */
export class ScrcpyMp4Recorder {
  private muxer: Muxer<ArrayBufferTarget> | null = null;
  private target: ArrayBufferTarget | null = null;
  private codec: "h264" | "h265" = "h264";
  private initWidth = 0;
  private initHeight = 0;
  private formatChanged = false;
  private configBytes: Uint8Array | null = null;
  private hasAudioTrack = false;
  private audioConfigSent = false;
  private videoMetaSent = false;
  private startedAtMs = 0;
  private lastVideoTsUs = -1;
  private lastAudioTsUs = -1;
  private frameCount = 0;

  constructor(
    private readonly options: {
      includeAudio?: boolean;
      onFormatChange?: () => void;
    } = {},
  ) {}

  get framesWritten(): number {
    return this.frameCount;
  }

  get hasFormatChanged(): boolean {
    return this.formatChanged;
  }

  get elapsedMs(): number {
    return this.startedAtMs > 0 ? Math.max(0, Date.now() - this.startedAtMs) : 0;
  }

  private markFormatChanged(): void {
    if (this.formatChanged) return;
    this.formatChanged = true;
    this.options.onFormatChange?.();
  }

  addVideoFrame(input: {
    codec: "h264" | "h265";
    width: number;
    height: number;
    frameType: 0 | 1 | 2;
    tsMs: number;
    payload: Uint8Array;
  }): void {
    if (this.formatChanged) {
      return;
    }
    if (input.frameType === 0) {
      if (this.muxer) {
        const dimChanged =
          input.width > 0 &&
          input.height > 0 &&
          (input.width !== this.initWidth || input.height !== this.initHeight);
        if (input.codec !== this.codec || dimChanged) {
          this.markFormatChanged();
          return;
        }
      }
      this.codec = input.codec;
      this.configBytes = new Uint8Array(input.payload);
      return;
    }
    const isKey = input.frameType === 1;
    // 首帧必须对齐关键帧，避免封装出的 MP4 开头绿屏/花屏
    if (!this.muxer) {
      if (!isKey || !this.configBytes || input.width <= 0 || input.height <= 0) {
        return;
      }
      this.codec = input.codec;
      this.initWidth = input.width;
      this.initHeight = input.height;
      this.hasAudioTrack = Boolean(this.options.includeAudio);
      this.target = new ArrayBufferTarget();
      this.muxer = new Muxer({
        target: this.target,
        video: {
          codec: input.codec === "h265" ? "hevc" : "avc",
          width: input.width,
          height: input.height,
        },
        ...(this.hasAudioTrack
          ? {
              audio: {
                codec: "opus",
                numberOfChannels: 2,
                sampleRate: 48_000,
              },
            }
          : {}),
        fastStart: "in-memory",
        firstTimestampBehavior: "offset",
      });
      this.startedAtMs = input.tsMs;
    } else if (
      input.codec !== this.codec ||
      (input.width > 0 &&
        input.height > 0 &&
        (input.width !== this.initWidth || input.height !== this.initHeight))
    ) {
      // 录屏中途发生旋转或编码切换时停止继续写入不兼容帧，确保已录片段可正常封装播放
      this.markFormatChanged();
      return;
    }

    const converted = annexBToLengthPrefixed(input.payload, this.codec);
    if (converted.byteLength === 0) {
      return;
    }
    const rawTsUs = Math.max(0, Math.round((input.tsMs - this.startedAtMs) * 1000));
    const tsUs = rawTsUs <= this.lastVideoTsUs ? this.lastVideoTsUs + 1000 : rawTsUs;
    this.lastVideoTsUs = tsUs;

    let meta: EncodedVideoChunkMetadata | undefined;
    if (!this.videoMetaSent && this.configBytes) {
      this.videoMetaSent = true;
      const description =
        this.codec === "h265"
          ? buildHevcDecoderDescription(this.configBytes)
          : buildAvcDecoderDescription(this.configBytes);
      const codecStr =
        this.codec === "h265"
          ? extractHevcCodecFromConfig(this.configBytes)
          : extractAvcCodecFromConfig(this.configBytes);
      meta = {
        decoderConfig: {
          codec: codecStr,
          ...(description ? { description } : {}),
        },
      };
    }

    this.muxer.addVideoChunkRaw(converted, isKey ? "key" : "delta", tsUs, 33_333, meta);
    this.frameCount += 1;
  }

  addAudioFrame(isConfig: boolean, tsMs: number, payload: Uint8Array): void {
    if (!this.muxer || !this.hasAudioTrack || this.formatChanged || payload.byteLength === 0) {
      return;
    }
    if (isConfig) {
      return;
    }
    const rawTsUs = Math.max(0, Math.round((tsMs - this.startedAtMs) * 1000));
    const tsUs = rawTsUs <= this.lastAudioTsUs ? this.lastAudioTsUs + 20_000 : rawTsUs;
    this.lastAudioTsUs = tsUs;
    const meta: EncodedAudioChunkMetadata | undefined = !this.audioConfigSent
      ? {
          decoderConfig: {
            codec: "opus",
            sampleRate: 48_000,
            numberOfChannels: 2,
          },
        }
      : undefined;
    this.audioConfigSent = true;
    this.muxer.addAudioChunkRaw(payload, "key", tsUs, 20_000, meta);
  }

  finish(): Blob | null {
    if (!this.muxer || !this.target || this.frameCount === 0) {
      return null;
    }
    try {
      this.muxer.finalize();
      return new Blob([this.target.buffer], { type: "video/mp4" });
    } finally {
      this.muxer = null;
      this.target = null;
    }
  }
}

/** 将失败现场 `.plclip` 零转码直接封装为通用 `.mp4` Blob 供下载分享。 */
export function muxReplayClipToMp4(clip: DecodedReplayClip): Blob | null {
  const recorder = new ScrcpyMp4Recorder({ includeAudio: false });
  for (const frame of clip.frames) {
    const frameType: 0 | 1 | 2 =
      frame.frameType === REPLAY_CLIP_FRAME_CONFIG
        ? 0
        : frame.frameType === REPLAY_CLIP_FRAME_KEY
          ? 1
          : 2;
    recorder.addVideoFrame({
      codec: clip.meta.codec,
      width: clip.meta.width,
      height: clip.meta.height,
      frameType,
      tsMs: clip.meta.startTsMs + frame.offsetMs,
      payload: frame.payload,
    });
  }
  return recorder.finish();
}

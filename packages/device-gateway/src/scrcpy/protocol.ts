import type { AudioPacket, DeviceMessage, VideoPacket } from "@pilot/contracts";

export const CODEC_H264 = 0x68323634;
export const CODEC_H265 = 0x68323635;

export const FLAG_SESSION = 1n << 63n;
export const FLAG_CONFIG = 1n << 62n;
export const FLAG_KEY_FRAME = 1n << 61n;

export const TYPE_INJECT_KEYCODE = 0;
export const TYPE_INJECT_TOUCH_EVENT = 2;
export const TYPE_INJECT_SCROLL_EVENT = 3;
export const TYPE_BACK_OR_SCREEN_ON = 4;
export const TYPE_EXPAND_NOTIFICATION_PANEL = 5;
export const TYPE_COLLAPSE_PANELS = 7;
export const TYPE_GET_CLIPBOARD = 8;
export const TYPE_SET_CLIPBOARD = 9;
export const TYPE_SET_DISPLAY_POWER = 10;
export const TYPE_ROTATE_DEVICE = 11;
export const TYPE_RESET_VIDEO = 17;

export const COPY_KEY_NONE = 0;
export const COPY_KEY_COPY = 1;
export const COPY_KEY_CUT = 2;

export const DEVICE_MSG_CLIPBOARD = 0;
export const DEVICE_MSG_ACK_CLIPBOARD = 1;
export const DEVICE_MSG_UHID_OUTPUT = 2;

export const MAX_CLIPBOARD_TEXT_BYTES = (1 << 18) - 14;
export const MAX_DEVICE_CLIPBOARD_TEXT_BYTES = (1 << 18) - 5;

export const ACTION_DOWN = 0;
export const ACTION_UP = 1;
export const ACTION_MOVE = 2;
export const ACTION_CANCEL = 3;

export const KEYCODE_ACTION_DOWN = 0;
export const KEYCODE_ACTION_UP = 1;
export const ANDROID_KEYCODE_HOME = 3;
export const ANDROID_KEYCODE_BACK = 4;
export const ANDROID_KEYCODE_VOLUME_UP = 24;
export const ANDROID_KEYCODE_VOLUME_DOWN = 25;
export const ANDROID_KEYCODE_APP_SWITCH = 187;
export const ANDROID_KEYCODE_WAKEUP = 224;

export function setDisplayPowerMessage(on: boolean): Uint8Array {
  return Uint8Array.from([TYPE_SET_DISPLAY_POWER, on ? 1 : 0]);
}

export function resetVideoMessage(): Uint8Array {
  return Uint8Array.from([TYPE_RESET_VIDEO]);
}

export function expandNotificationPanelMessage(): Uint8Array {
  return Uint8Array.from([TYPE_EXPAND_NOTIFICATION_PANEL]);
}

export function collapsePanelsMessage(): Uint8Array {
  return Uint8Array.from([TYPE_COLLAPSE_PANELS]);
}

export function rotateDeviceMessage(): Uint8Array {
  return Uint8Array.from([TYPE_ROTATE_DEVICE]);
}

export function getClipboardMessage(copyKey = COPY_KEY_NONE): Uint8Array {
  if (copyKey !== COPY_KEY_NONE && copyKey !== COPY_KEY_COPY && copyKey !== COPY_KEY_CUT) {
    throw new Error(`invalid copy key: ${copyKey}`);
  }
  return Uint8Array.from([TYPE_GET_CLIPBOARD, copyKey]);
}

export function setClipboardMessage(
  text: string,
  sequence: bigint,
  options?: { paste?: boolean },
): Uint8Array {
  const payload = Buffer.from(text, "utf8");
  if (payload.byteLength > MAX_CLIPBOARD_TEXT_BYTES) {
    throw new Error(`clipboard text too large: ${payload.byteLength} bytes`);
  }
  const out = Buffer.allocUnsafe(14 + payload.byteLength);
  out.writeUInt8(TYPE_SET_CLIPBOARD, 0);
  out.writeBigUInt64BE(BigInt.asUintN(64, sequence), 1);
  out.writeUInt8(options?.paste ? 1 : 0, 9);
  out.writeUInt32BE(payload.byteLength, 10);
  payload.copy(out, 14);
  return out;
}

export function injectTouchMessage(params: {
  action: number;
  x: number;
  y: number;
  width: number;
  height: number;
  pointerId?: bigint;
  pressure?: number;
  actionButton?: number;
  buttons?: number;
}): Uint8Array {
  const { action, x, y, width, height } = params;
  if (
    action !== ACTION_DOWN &&
    action !== ACTION_UP &&
    action !== ACTION_MOVE &&
    action !== ACTION_CANCEL
  ) {
    throw new Error(`invalid touch action: ${action}`);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("touch coordinates must be finite numbers");
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("screen size must be positive");
  }
  const safeWidth = Math.min(0xffff, Math.trunc(width));
  const safeHeight = Math.min(0xffff, Math.trunc(height));
  const defaultPressure = action === ACTION_UP || action === ACTION_CANCEL ? 0.0 : 1.0;
  const clampedPressure = Math.min(1, Math.max(0, params.pressure ?? defaultPressure));
  const pressureU16 = Math.round(clampedPressure * 0xffff);
  const out = Buffer.allocUnsafe(32);
  out.writeUInt8(TYPE_INJECT_TOUCH_EVENT, 0);
  out.writeUInt8(action, 1);
  out.writeBigUInt64BE(BigInt.asUintN(64, params.pointerId ?? 1n), 2);
  out.writeInt32BE(Math.trunc(x), 10);
  out.writeInt32BE(Math.trunc(y), 14);
  out.writeUInt16BE(safeWidth, 18);
  out.writeUInt16BE(safeHeight, 20);
  out.writeUInt16BE(pressureU16, 22);
  out.writeInt32BE(params.actionButton ?? 0, 24);
  out.writeInt32BE(params.buttons ?? 0, 28);
  return out;
}

function i16Fixed(value: number): number {
  if (value <= -1) {
    return -0x8000;
  }
  if (value >= 1) {
    return 0x7fff;
  }
  return Math.trunc(value * 32768);
}

export function injectScrollMessage(params: {
  x: number;
  y: number;
  width: number;
  height: number;
  hscroll: number;
  vscroll: number;
  buttons?: number;
}): Uint8Array {
  const { x, y, width, height, hscroll, vscroll } = params;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(hscroll) ||
    !Number.isFinite(vscroll)
  ) {
    throw new Error("scroll parameters must be finite numbers");
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("screen size must be positive");
  }
  const safeWidth = Math.min(0xffff, Math.trunc(width));
  const safeHeight = Math.min(0xffff, Math.trunc(height));
  const norm = (v: number) => Math.max(-1, Math.min(1, v / 16.0));
  const out = Buffer.allocUnsafe(21);
  out.writeUInt8(TYPE_INJECT_SCROLL_EVENT, 0);
  out.writeInt32BE(Math.trunc(x), 1);
  out.writeInt32BE(Math.trunc(y), 5);
  out.writeUInt16BE(safeWidth, 9);
  out.writeUInt16BE(safeHeight, 11);
  out.writeInt16BE(i16Fixed(norm(hscroll)), 13);
  out.writeInt16BE(i16Fixed(norm(vscroll)), 15);
  out.writeUInt32BE((params.buttons ?? 0) >>> 0, 17);
  return out;
}

export function keycodeMessage(
  action: number,
  keycode: number,
  options?: { repeat?: number; metastate?: number },
): Uint8Array {
  if (action !== KEYCODE_ACTION_DOWN && action !== KEYCODE_ACTION_UP) {
    throw new Error(`invalid keycode action: ${action}`);
  }
  const out = Buffer.allocUnsafe(14);
  out.writeUInt8(TYPE_INJECT_KEYCODE, 0);
  out.writeUInt8(action, 1);
  out.writeUInt32BE(keycode >>> 0, 2);
  out.writeUInt32BE((options?.repeat ?? 0) >>> 0, 6);
  out.writeUInt32BE((options?.metastate ?? 0) >>> 0, 10);
  return out;
}

export function encodeCodecId(codec: number): Uint8Array {
  const out = Buffer.allocUnsafe(4);
  out.writeUInt32BE(codec >>> 0, 0);
  return out;
}

export function encodeFrame(
  payload: Uint8Array,
  pts = 0n,
  options?: { config?: boolean; keyFrame?: boolean },
): Uint8Array {
  let flags = options?.config ? FLAG_CONFIG : pts & ~(FLAG_SESSION | FLAG_CONFIG | FLAG_KEY_FRAME);
  if (options?.keyFrame) {
    flags |= FLAG_KEY_FRAME;
  }
  const header = Buffer.allocUnsafe(12);
  header.writeBigUInt64BE(BigInt.asUintN(64, flags), 0);
  header.writeUInt32BE(payload.byteLength, 8);
  return Buffer.concat([header, payload]);
}

const MAX_VIDEO_DIMENSION = 16_384;

export class ScrcpyStreamReader {
  // 分片队列缓存半包，满帧时单次拷贝至 framed 缓冲，消除大关键帧分片到达时的 O(n^2) Buffer.concat
  private chunks: Uint8Array[] = [];
  private headOffset = 0;
  private bufferedBytes = 0;
  private readonly headerScratch = Buffer.allocUnsafe(12);
  private headerDone = false;
  codec?: number;
  width = 0;
  height = 0;

  private resetQueue(): void {
    this.chunks = [];
    this.headOffset = 0;
    this.bufferedBytes = 0;
  }

  private peekByte(offset: number): number | undefined {
    if (offset < 0 || offset >= this.bufferedBytes) {
      return undefined;
    }
    let remaining = offset;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      if (!chunk) {
        continue;
      }
      const start = i === 0 ? this.headOffset : 0;
      const avail = chunk.byteLength - start;
      if (remaining < avail) {
        return chunk[start + remaining];
      }
      remaining -= avail;
    }
    return undefined;
  }

  private peekHeader(length: number): Buffer {
    const first = this.chunks[0];
    if (first && first.byteLength - this.headOffset >= length) {
      return Buffer.from(first.buffer, first.byteOffset + this.headOffset, length);
    }
    let copied = 0;
    for (let i = 0; i < this.chunks.length && copied < length; i++) {
      const chunk = this.chunks[i];
      if (!chunk) {
        continue;
      }
      const start = i === 0 ? this.headOffset : 0;
      const take = Math.min(length - copied, chunk.byteLength - start);
      this.headerScratch.set(chunk.subarray(start, start + take), copied);
      copied += take;
    }
    return this.headerScratch;
  }

  private discard(count: number): void {
    let remaining = count;
    while (remaining > 0 && this.chunks.length > 0) {
      const first = this.chunks[0];
      if (!first) {
        this.chunks.shift();
        this.headOffset = 0;
        continue;
      }
      const avail = first.byteLength - this.headOffset;
      if (remaining < avail) {
        this.headOffset += remaining;
        this.bufferedBytes -= remaining;
        return;
      }
      remaining -= avail;
      this.bufferedBytes -= avail;
      this.chunks.shift();
      this.headOffset = 0;
    }
    if (this.bufferedBytes <= 0) {
      this.resetQueue();
    }
  }

  private copyPayloadInto(target: Buffer, targetOffset: number, length: number): void {
    let copied = 0;
    while (copied < length && this.chunks.length > 0) {
      const first = this.chunks[0];
      if (!first) {
        this.chunks.shift();
        this.headOffset = 0;
        continue;
      }
      const avail = first.byteLength - this.headOffset;
      const take = Math.min(length - copied, avail);
      target.set(first.subarray(this.headOffset, this.headOffset + take), targetOffset + copied);
      copied += take;
      this.bufferedBytes -= take;
      if (take < avail) {
        this.headOffset += take;
      } else {
        this.chunks.shift();
        this.headOffset = 0;
      }
    }
    if (this.bufferedBytes <= 0) {
      this.resetQueue();
    }
  }

  feed(data: Uint8Array): VideoPacket[] {
    if (data.byteLength === 0) {
      return [];
    }
    this.chunks.push(data);
    this.bufferedBytes += data.byteLength;
    const packets: VideoPacket[] = [];

    while (true) {
      if (!this.headerDone) {
        if (this.bufferedBytes < 4) {
          break;
        }
        const hdr = this.peekHeader(4);
        this.codec = hdr.readUInt32BE(0);
        this.discard(4);
        this.headerDone = true;
      }

      const firstByte = this.peekByte(0);
      if (firstByte !== undefined && (firstByte & 0x80) !== 0) {
        if (this.bufferedBytes < 12) {
          break;
        }
        const hdr = this.peekHeader(12);
        const flags = hdr.readInt32BE(0);
        if (flags !== -0x80000000) {
          this.resetQueue();
          throw new Error(`invalid session meta flags: 0x${(flags >>> 0).toString(16)}`);
        }
        const width = hdr.readUInt32BE(4);
        const height = hdr.readUInt32BE(8);
        if (
          width === 0 ||
          height === 0 ||
          width > MAX_VIDEO_DIMENSION ||
          height > MAX_VIDEO_DIMENSION
        ) {
          this.resetQueue();
          throw new Error(`invalid session video dimensions: ${width}x${height}`);
        }
        this.width = width;
        this.height = height;
        this.discard(12);
        continue;
      }

      if (this.bufferedBytes < 12) {
        break;
      }

      const hdr = this.peekHeader(12);
      const flags = hdr.readBigUInt64BE(0);
      const size = hdr.readUInt32BE(8);
      if (size > 32 * 1024 * 1024) {
        this.resetQueue();
        throw new Error(`invalid frame size: ${size}`);
      }
      if (this.bufferedBytes < 12 + size) {
        break;
      }
      const isConfig = (flags & FLAG_CONFIG) !== 0n;
      const isKey = (flags & FLAG_KEY_FRAME) !== 0n;
      const frameType = isConfig ? 0 : isKey ? 1 : 2;
      // 单次分配并写入 [frameType, ...payload]，避免协议层与 WS 广播层重复整帧拷贝
      const framed = Buffer.allocUnsafe(1 + size);
      framed[0] = frameType;
      this.discard(12);
      this.copyPayloadInto(framed, 1, size);
      const payload = framed.subarray(1);
      packets.push({
        payload,
        framed,
        codec: this.codec,
        pts: flags & 0x1fff_ffff_ffff_ffffn,
        config: isConfig,
        keyFrame: isKey,
        session: false,
        width: this.width,
        height: this.height,
      });
    }

    return packets;
  }
}

export const CODEC_OPUS = 0x6f707573; // "opus"
const MAX_AUDIO_PACKET_BYTES = 1024 * 1024;

/**
 * 解析 Scrcpy 音频流（4 字节 codec 头 + [8B flags+pts][4B size][payload]）；
 * 设备不支持音频（Android < 11）时会发送 codec=0/1 并断开，此处静默标记 disabled。
 */
export class ScrcpyAudioStreamReader {
  private buf: Buffer = Buffer.alloc(0);
  private headerDone = false;
  codec = 0;
  disabled = false;

  feed(data: Uint8Array): AudioPacket[] {
    if (this.disabled || data.byteLength === 0) {
      return [];
    }
    this.buf = this.buf.byteLength === 0 ? Buffer.from(data) : Buffer.concat([this.buf, data]);
    const packets: AudioPacket[] = [];

    while (true) {
      if (!this.headerDone) {
        if (this.buf.byteLength < 4) {
          break;
        }
        this.codec = this.buf.readUInt32BE(0);
        this.buf = this.buf.subarray(4);
        this.headerDone = true;
        // scrcpy 协议：0 = 音频被设备端禁用，1 = 音频编码器初始化失败
        if (this.codec === 0 || this.codec === 1) {
          this.disabled = true;
          this.buf = Buffer.alloc(0);
          return packets;
        }
      }

      if (this.buf.byteLength < 12) {
        break;
      }
      const flags = this.buf.readBigUInt64BE(0);
      const size = this.buf.readUInt32BE(8);
      if (size > MAX_AUDIO_PACKET_BYTES) {
        this.disabled = true;
        this.buf = Buffer.alloc(0);
        throw new Error(`invalid audio frame size: ${size}`);
      }
      if (this.buf.byteLength < 12 + size) {
        break;
      }
      const isConfig = (flags & FLAG_CONFIG) !== 0n;
      const frameType = isConfig ? 3 : 4;
      const framed = Buffer.allocUnsafe(1 + size);
      framed.writeUInt8(frameType, 0);
      this.buf.copy(framed, 1, 12, 12 + size);
      this.buf = this.buf.subarray(12 + size);
      packets.push({
        payload: framed.subarray(1),
        framed,
        codec: this.codec,
        pts: flags & ~(FLAG_SESSION | FLAG_CONFIG | FLAG_KEY_FRAME),
        config: isConfig,
      });
    }

    return packets;
  }
}

export class ScrcpyDeviceMessageReader {
  private buf: Buffer = Buffer.alloc(0);

  feed(data: Uint8Array): DeviceMessage[] {
    if (data.byteLength === 0) {
      return [];
    }
    this.buf =
      this.buf.byteLength === 0
        ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        : Buffer.concat([this.buf, data]);
    const messages: DeviceMessage[] = [];

    while (this.buf.byteLength > 0) {
      const kind = this.buf.readUInt8(0);
      if (kind === DEVICE_MSG_CLIPBOARD) {
        if (this.buf.byteLength < 5) {
          break;
        }
        const size = this.buf.readUInt32BE(1);
        if (size > MAX_DEVICE_CLIPBOARD_TEXT_BYTES) {
          this.buf = Buffer.alloc(0);
          throw new Error(`invalid clipboard text size: ${size}`);
        }
        if (this.buf.byteLength < 5 + size) {
          break;
        }
        const text = this.buf.subarray(5, 5 + size).toString("utf8");
        this.buf = this.buf.byteLength === 5 + size ? Buffer.alloc(0) : this.buf.subarray(5 + size);
        messages.push({ type: "clipboard", text });
      } else if (kind === DEVICE_MSG_ACK_CLIPBOARD) {
        if (this.buf.byteLength < 9) {
          break;
        }
        const sequence = this.buf.readBigUInt64BE(1);
        this.buf = this.buf.byteLength === 9 ? Buffer.alloc(0) : this.buf.subarray(9);
        messages.push({ type: "ack_clipboard", sequence });
      } else if (kind === DEVICE_MSG_UHID_OUTPUT) {
        if (this.buf.byteLength < 5) {
          break;
        }
        const size = this.buf.readUInt16BE(3);
        if (this.buf.byteLength < 5 + size) {
          break;
        }
        this.buf = this.buf.byteLength === 5 + size ? Buffer.alloc(0) : this.buf.subarray(5 + size);
      } else {
        this.buf = Buffer.alloc(0);
        throw new Error(`unknown device message type: ${kind}`);
      }
    }

    return messages;
  }
}

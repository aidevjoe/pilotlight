/**
 * 基于 WebCodecs AudioDecoder + Web Audio API 的 Scrcpy Opus 实时音频播放器：
 * - 由用户点击解除静音时在手势上下文中启动，避免浏览器自动播放拦截
 * - 内置 20ms~220ms 抖动窗口调度，兼顾低延迟与防爆音
 */
export class ScrcpyAudioPlayer {
  private audioCtx?: AudioContext;
  private decoder?: AudioDecoder;
  private nextPlayTime = 0;
  private timestampUs = 0;
  private active = false;
  private configured = false;

  static isSupported(): boolean {
    return typeof AudioDecoder !== "undefined" && typeof AudioContext !== "undefined";
  }

  get running(): boolean {
    return this.active;
  }

  start(): boolean {
    if (this.active) {
      return true;
    }
    if (!ScrcpyAudioPlayer.isSupported()) {
      return false;
    }
    try {
      const ctx = new AudioContext({ sampleRate: 48_000, latencyHint: "interactive" });
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      this.audioCtx = ctx;
      this.nextPlayTime = 0;
      this.timestampUs = 0;
      this.active = true;
      this.configureDecoder();
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  feed(isConfig: boolean, payload: Uint8Array): void {
    if (!this.active || payload.byteLength === 0) {
      return;
    }
    if (isConfig) {
      // Scrcpy Opus 头部若为标准 OpusHead（"OpusHead" 19B+）则附带 description 重配，否则沿用默认 48kHz 双声道配置
      if (
        payload.byteLength >= 19 &&
        payload[0] === 0x4f &&
        payload[1] === 0x70 &&
        payload[2] === 0x75 &&
        payload[3] === 0x73
      ) {
        this.configureDecoder(payload);
      }
      return;
    }
    if (!this.configured || this.decoder?.state !== "configured") {
      this.configureDecoder();
    }
    if (this.decoder?.state !== "configured") {
      return;
    }
    // 防止后台切回时积压过多音频包
    if (this.decoder.decodeQueueSize > 12) {
      return;
    }
    try {
      this.decoder.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: this.timestampUs,
          data: payload,
        }),
      );
      // Opus 帧通常为 20ms
      this.timestampUs += 20_000;
    } catch {
      // 忽略偶发坏包
    }
  }

  stop(): void {
    this.active = false;
    this.configured = false;
    this.nextPlayTime = 0;
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // Ignore close errors
      }
      this.decoder = undefined;
    }
    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = undefined;
      void ctx.close().catch(() => {});
    }
  }

  private configureDecoder(description?: Uint8Array): void {
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // Ignore
      }
      this.decoder = undefined;
      this.configured = false;
    }
    if (!this.active) {
      return;
    }
    try {
      const decoder = new AudioDecoder({
        output: (audioData) => {
          this.scheduleAudioData(audioData);
        },
        error: () => {
          this.configured = false;
        },
      });
      const cfg: AudioDecoderConfig = {
        codec: "opus",
        sampleRate: 48_000,
        numberOfChannels: 2,
        ...(description ? { description } : {}),
      };
      decoder.configure(cfg);
      this.decoder = decoder;
      this.configured = true;
    } catch {
      this.configured = false;
    }
  }

  private scheduleAudioData(audioData: AudioData): void {
    const ctx = this.audioCtx;
    if (!ctx || !this.active || ctx.state === "closed") {
      audioData.close();
      return;
    }
    try {
      const channels = Math.max(1, audioData.numberOfChannels);
      const frames = audioData.numberOfFrames;
      const sampleRate = audioData.sampleRate || 48_000;
      const buffer = ctx.createBuffer(channels, frames, sampleRate);
      const isPlanar = audioData.format?.endsWith("-planar") ?? false;

      if (isPlanar) {
        for (let ch = 0; ch < channels; ch++) {
          const dest = new Float32Array(frames);
          audioData.copyTo(dest, { planeIndex: ch, format: "f32-planar" });
          buffer.copyToChannel(dest, ch);
        }
      } else {
        const interleaved = new Float32Array(frames * channels);
        audioData.copyTo(interleaved, { planeIndex: 0, format: "f32" });
        for (let ch = 0; ch < channels; ch++) {
          const dest = buffer.getChannelData(ch);
          for (let i = 0; i < frames; i++) {
            dest[i] = interleaved[i * channels + ch] ?? 0;
          }
        }
      }

      const now = ctx.currentTime;
      // 超过 220ms 缓冲或落后于当前时钟时重锚，确保音画低延迟同步
      if (this.nextPlayTime < now + 0.005 || this.nextPlayTime > now + 0.22) {
        this.nextPlayTime = now + 0.025;
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start(this.nextPlayTime);
      this.nextPlayTime += buffer.duration;
    } catch {
      // Ignore transient playback scheduling error
    } finally {
      audioData.close();
    }
  }
}

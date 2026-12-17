// Browser-only audio helpers. Everything is converted to 16 kHz mono 16-bit WAV in
// ~2-minute segments (~3.8 MB each): small enough for one request, and a format Gemini accepts.

export const TARGET_RATE = 16000;
export const SEGMENT_SECONDS = 120;
const SEGMENT_SAMPLES = TARGET_RATE * SEGMENT_SECONDS;

export function encodeWav(samples: Int16Array, rate = TARGET_RATE): Blob {
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const write = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  write(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  write(36, "data");
  v.setUint32(40, samples.length * 2, true);
  return new Blob([header, samples.buffer as ArrayBuffer], { type: "audio/wav" });
}

function toInt16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/** Streaming downsampler: averages each window of input samples (a crude low-pass) into one output sample. */
class Resampler {
  private sum = 0;
  private n = 0;
  private phase = 0;
  constructor(private ratio: number) {} // input rate / output rate, e.g. 48000/16000 = 3
  process(input: Float32Array): Float32Array {
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      this.sum += input[i];
      this.n++;
      this.phase += 1;
      if (this.phase >= this.ratio) {
        out.push(this.sum / this.n);
        this.sum = 0;
        this.n = 0;
        this.phase -= this.ratio;
      }
    }
    return Float32Array.from(out);
  }
}

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0];
    if (ch && ch[0]) {
      const mono = new Float32Array(ch[0].length);
      for (let c = 0; c < ch.length; c++) for (let i = 0; i < mono.length; i++) mono[i] += ch[c][i] / ch.length;
      this.port.postMessage(mono, [mono.buffer]);
    }
    return true;
  }
}
registerProcessor("tap", Tap);`;

export type RecorderEvents = {
  onSegment: (wav: Blob, index: number) => void;
  onLevel?: (rms: number) => void;
};

/** Live meeting recorder: emits a WAV segment every SEGMENT_SECONDS, plus a compressed backup file. */
export class MeetingRecorder {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  private node?: AudioWorkletNode;
  private backup?: MediaRecorder;
  private backupParts: Blob[] = [];
  private buffer: Int16Array[] = [];
  private buffered = 0;
  private index: number;
  private paused = false;
  elapsedSamples = 0;

  /** The index the next segment would get. */
  get nextIndex() {
    return this.index;
  }

  constructor(private events: RecorderEvents, startIndex: number) {
    this.index = startIndex;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.ctx = new AudioContext();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    await this.ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "tap");
    const resampler = new Resampler(this.ctx.sampleRate / TARGET_RATE);
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (this.paused) return;
      const f = e.data;
      if (this.events.onLevel) {
        let sum = 0;
        for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
        this.events.onLevel(Math.sqrt(sum / f.length));
      }
      this.push(toInt16(resampler.process(f)));
    };
    source.connect(this.node);
    // Keep the graph running without playing the microphone through the speakers.
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);

    // Compressed copy the organiser can download and keep (~10 MB per hour).
    try {
      this.backup = new MediaRecorder(this.stream, { audioBitsPerSecond: 24000 });
      this.backup.ondataavailable = (e) => e.data.size && this.backupParts.push(e.data);
      this.backup.start(10_000);
    } catch {
      this.backup = undefined;
    }
  }

  private push(samples: Int16Array) {
    this.buffer.push(samples);
    this.buffered += samples.length;
    this.elapsedSamples += samples.length;
    if (this.buffered >= SEGMENT_SAMPLES) this.flush();
  }

  private flush() {
    if (!this.buffered) return;
    const all = new Int16Array(this.buffered);
    let o = 0;
    for (const b of this.buffer) {
      all.set(b, o);
      o += b.length;
    }
    this.buffer = [];
    this.buffered = 0;
    this.events.onSegment(encodeWav(all), this.index++);
  }

  pause() {
    this.paused = true;
    if (this.backup?.state === "recording") this.backup.pause();
  }

  resume() {
    this.paused = false;
    if (this.backup?.state === "paused") this.backup.resume();
  }

  /** Stops recording, emits the last partial segment and returns the backup recording (if any). */
  async stop(): Promise<Blob | null> {
    this.flush();
    this.node?.disconnect();
    const backup = await new Promise<Blob | null>((resolve) => {
      if (!this.backup || this.backup.state === "inactive") return resolve(null);
      this.backup.onstop = () =>
        resolve(this.backupParts.length ? new Blob(this.backupParts, { type: this.backup!.mimeType }) : null);
      this.backup.stop();
    });
    this.stream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close();
    return backup;
  }
}

/**
 * Splits an existing recording (mp3, m4a, wav, webm, ogg ...) into WAV segments.
 * Decoding happens in the browser at 16 kHz, so a 1-hour file needs roughly 250 MB of memory.
 */
export async function splitFile(file: File): Promise<{ segments: Blob[]; seconds: number }> {
  const bytes = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, TARGET_RATE);
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(bytes);
  } catch {
    throw new Error("This browser cannot read that audio file. Try MP3, M4A or WAV, or use Chrome.");
  }
  const len = decoded.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const ch = decoded.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += ch[i] / decoded.numberOfChannels;
  }
  const segments: Blob[] = [];
  for (let start = 0; start < len; start += SEGMENT_SAMPLES) {
    segments.push(encodeWav(toInt16(mono.subarray(start, Math.min(len, start + SEGMENT_SAMPLES)))));
  }
  return { segments, seconds: len / TARGET_RATE };
}

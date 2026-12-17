// Browser-only audio helpers. Live recordings (and files that need converting) become
// 16 kHz mono 16-bit WAV in blocks of up to 30 minutes (~58 MB), uploaded straight to Gemini.

export const TARGET_RATE = 16000;
export const SEGMENT_SECONDS = 30 * 60;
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

/** Reads a file's duration and whether it has a video track, without decoding it. */
export function probeFile(file: File): Promise<{ duration: number | null; hasVideo: boolean }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement("video");
    let settled = false;
    const done = (r: { duration: number | null; hasVideo: boolean }) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      el.removeAttribute("src");
      resolve(r);
    };
    el.preload = "metadata";
    el.muted = true;
    el.onloadedmetadata = () =>
      done({ duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null, hasVideo: el.videoWidth > 0 });
    el.onerror = () => done({ duration: null, hasVideo: false });
    setTimeout(() => done({ duration: null, hasVideo: false }), 15000);
    el.src = url;
  });
}

const BY_EXTENSION: Record<string, string> = {
  mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", wav: "audio/wav",
  ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", webm: "audio/webm",
};

/**
 * Picks how to send a file to Gemini: its upload type, plus the names to try in the prompt
 * (some containers go by several). Returns null when the browser should convert it to WAV first.
 */
export function geminiTypes(file: File, hasVideo: boolean): { upload: string; tryAs: string[] } | null {
  if (hasVideo) return null; // video frames would use far more of the free quota than the audio
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type = (file.type || BY_EXTENSION[ext] || "").toLowerCase();
  if (/mp4|m4a|x-m4a/.test(type)) return { upload: "audio/mp4", tryAs: ["audio/mp4", "audio/m4a", "audio/aac", "video/mp4"] };
  if (/mpeg|mp3/.test(type)) return { upload: "audio/mpeg", tryAs: ["audio/mp3", "audio/mpeg"] };
  if (/wav/.test(type)) return { upload: "audio/wav", tryAs: ["audio/wav"] };
  if (/aac/.test(type)) return { upload: "audio/aac", tryAs: ["audio/aac"] };
  if (/ogg|opus/.test(type)) return { upload: "audio/ogg", tryAs: ["audio/ogg", "audio/opus"] };
  if (/flac/.test(type)) return { upload: "audio/flac", tryAs: ["audio/flac"] };
  if (/webm/.test(type)) return { upload: "audio/webm", tryAs: ["audio/webm", "video/webm"] };
  return null; // e.g. AMR or 3GP from older phones
}

/**
 * Converts a recording the browser can play (including video files) into 30-minute WAV blocks.
 * Decoding happens in memory, roughly 250 MB per hour of audio, so long files need a laptop.
 */
export async function convertToWav(file: File): Promise<{ segments: Blob[]; seconds: number }> {
  const bytes = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, TARGET_RATE);
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(bytes);
  } catch {
    throw new Error("This browser cannot read that file. Try Chrome, or convert it to MP3 first.");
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

// Sends recordings to Gemini one at a time, in order:
//   1. ask our server for a one-time upload URL,
//   2. upload the file straight from the browser to Google (with progress),
//   3. ask our server to transcribe it in windows of up to 30 minutes.
// Each window becomes one transcript part (seq). Retries cover network errors and free-tier rate limits.

export const WINDOW_SECONDS = 30 * 60;

export type ItemState = {
  key: number;
  label: string;
  status: "waiting" | "uploading" | "transcribing" | "done" | "failed";
  progress: number; // 0..1 during upload
  windowsDone: number;
  windows: number;
  error?: string;
};

type Item = {
  state: ItemState;
  blob: Blob;
  uploadType: string;
  tryAs: string[];
  duration: number | null;
  firstSeq: number;
  fileName?: string;
};

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Pipeline {
  private items: Item[] = [];
  private running = false;
  private nextKey = 0;

  constructor(
    private meetingId: string,
    private onChange: (states: ItemState[]) => void,
    private onTranscribed: (seq: number, text: string, source: string | null) => void,
  ) {}

  /** Adds a recording and reserves transcript part numbers for it. Returns the next free part number. */
  add(opts: { blob: Blob; label: string; uploadType: string; tryAs: string[]; duration: number | null; firstSeq: number }) {
    const windows = opts.duration ? Math.max(1, Math.ceil(opts.duration / WINDOW_SECONDS - 0.02)) : 1;
    this.items.push({
      ...opts,
      state: { key: this.nextKey++, label: opts.label, status: "waiting", progress: 0, windowsDone: 0, windows },
    });
    this.emit();
    void this.run();
    return opts.firstSeq + windows;
  }

  get busy() {
    return this.items.some((i) => i.state.status !== "done" && i.state.status !== "failed");
  }

  retryFailed() {
    for (const i of this.items) if (i.state.status === "failed") Object.assign(i.state, { status: "waiting", error: undefined });
    this.emit();
    void this.run();
  }

  private emit() {
    this.onChange(this.items.map((i) => ({ ...i.state })));
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      let item: Item | undefined;
      while ((item = this.items.find((i) => i.state.status === "waiting"))) {
        try {
          await this.process(item);
          item.state.status = "done";
          item.blob = new Blob(); // free memory
        } catch (err) {
          item.state.status = "failed";
          item.state.error = (err as Error).message;
        }
        this.emit();
      }
    } finally {
      this.running = false;
    }
  }

  private async process(item: Item) {
    const s = item.state;
    if (!item.fileName) {
      s.status = "uploading";
      s.progress = 0;
      this.emit();
      item.fileName = await this.withRetry(() => this.upload(item));
    }
    s.status = "transcribing";
    this.emit();
    for (let w = s.windowsDone; w < s.windows; w++) {
      const start = w * WINDOW_SECONDS;
      const end = item.duration ? Math.min(item.duration, (w + 1) * WINDOW_SECONDS) : undefined;
      const res = await this.withRetry(() =>
        this.post(`/api/meetings/${this.meetingId}/transcribe`, {
          fileName: item.fileName,
          mimeTypes: item.tryAs,
          seq: item.firstSeq + w,
          ...(s.windows > 1 && end ? { start, end } : {}),
          last: w === s.windows - 1,
          source: s.windows > 1 && end ? `${s.label} (${clock(start)}–${clock(end)})` : s.label,
        }),
      );
      this.onTranscribed(res.seq, res.text, res.source ?? null);
      s.windowsDone = w + 1;
      this.emit();
    }
  }

  private async upload(item: Item): Promise<string> {
    const { uploadUrl } = await this.post(`/api/meetings/${this.meetingId}/uploads`, {
      size: item.blob.size,
      mimeType: item.uploadType,
    });
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", uploadUrl);
      xhr.setRequestHeader("x-goog-upload-command", "upload, finalize");
      xhr.setRequestHeader("x-goog-upload-offset", "0");
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          item.state.progress = e.loaded / e.total;
          this.emit();
        }
      };
      xhr.onload = () => {
        try {
          const name = JSON.parse(xhr.responseText).file?.name;
          if (xhr.status >= 200 && xhr.status < 300 && name) return resolve(name);
        } catch {}
        reject(Object.assign(new Error(`Upload failed (HTTP ${xhr.status})`), { retry: xhr.status >= 500 || xhr.status === 429 }));
      };
      xhr.onerror = () => reject(Object.assign(new Error("Upload interrupted. Check the internet connection."), { retry: true }));
      xhr.send(item.blob);
    });
  }

  private async post(url: string, body: unknown) {
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      throw Object.assign(new Error("Network error. Check the internet connection."), { retry: true });
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const message = res.status === 429 ? "The free AI quota is busy; waiting to retry…" : data.error || `HTTP ${res.status}`;
    throw Object.assign(new Error(message), { retry: res.status === 429 || res.status >= 500, rateLimited: res.status === 429 });
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let delay = 5000;
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        const e = err as Error & { retry?: boolean; rateLimited?: boolean };
        if (!e.retry || attempt >= 5) throw e;
        if (e.rateLimited) delay = Math.max(delay, 30000);
        await sleep(delay);
        delay = Math.min(delay * 2, 120000);
      }
    }
  }
}

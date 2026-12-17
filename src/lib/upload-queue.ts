// Uploads segments one at a time, in order, retrying on network errors and
// free-tier rate limits (HTTP 429) with backoff. Segments stay in memory until transcribed.

export type SegmentState = { index: number; status: "waiting" | "sending" | "done" | "failed"; error?: string };

export class UploadQueue {
  private items: { index: number; blob: Blob }[] = [];
  private running = false;
  states = new Map<number, SegmentState>();

  constructor(
    private meetingId: string,
    private onChange: (q: UploadQueue) => void,
    private onTranscribed: (index: number, text: string) => void,
  ) {}

  get pending() {
    return [...this.states.values()].filter((s) => s.status === "waiting" || s.status === "sending").length;
  }

  add(blob: Blob, index: number) {
    this.items.push({ index, blob });
    this.states.set(index, { index, status: "waiting" });
    this.onChange(this);
    void this.run();
  }

  retryFailed() {
    for (const s of this.states.values()) if (s.status === "failed") s.status = "waiting";
    this.onChange(this);
    void this.run();
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      while (true) {
        const item = this.items.find((i) => this.states.get(i.index)?.status === "waiting");
        if (!item) break;
        const state = this.states.get(item.index)!;
        state.status = "sending";
        state.error = undefined;
        this.onChange(this);
        const result = await this.send(item.index, item.blob);
        if (result.ok) {
          state.status = "done";
          this.items = this.items.filter((i) => i !== item);
          this.onTranscribed(item.index, result.text);
        } else {
          state.status = "failed";
          state.error = result.error;
        }
        this.onChange(this);
      }
    } finally {
      this.running = false;
    }
  }

  private async send(index: number, blob: Blob): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    let delay = 5000;
    let lastError = "Unknown error";
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const res = await fetch(`/api/meetings/${this.meetingId}/chunks?seq=${index}`, {
          method: "POST",
          headers: { "content-type": blob.type || "audio/wav" },
          body: blob,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return { ok: true, text: data.text ?? "" };
        lastError = data.error || `HTTP ${res.status}`;
        // Only rate limits and server/network trouble are worth retrying.
        if (res.status !== 429 && res.status < 500) return { ok: false, error: lastError };
        if (res.status === 429) delay = Math.max(delay, 20000);
      } catch {
        lastError = "Network error. Check the internet connection.";
      }
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 60000);
    }
    return { ok: false, error: lastError };
  }
}

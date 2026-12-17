"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { convertToWav, geminiTypes, MeetingRecorder, probeFile, TARGET_RATE } from "@/lib/audio";
import { Pipeline, type ItemState } from "@/lib/pipeline";
import { MinutesPreview } from "./minutes-preview";

type Meeting = { id: string; title: string; meeting_date: string | null; location: string | null;
  attendees: string | null; notes: string | null };
type Chunk = { seq: number; text: string; source?: string | null };

const fmt = (sec: number) => {
  const s = Math.floor(sec);
  return `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const safeName = (s: string) => s.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "meeting";

export function MeetingClient({ id }: { id: string }) {
  const router = useRouter();
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [loadError, setLoadError] = useState("");

  // Audio
  const [recState, setRecState] = useState<"idle" | "recording" | "paused" | "stopping">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [items, setItems] = useState<ItemState[]>([]);
  const [backup, setBackup] = useState<Blob | null>(null);
  const [audioMsg, setAudioMsg] = useState("");
  const recorder = useRef<MeetingRecorder | null>(null);
  const pipeline = useRef<Pipeline | null>(null);
  const nextIndex = useRef(0);

  // Minutes
  const [markdown, setMarkdown] = useState("");
  const [savedMarkdown, setSavedMarkdown] = useState("");
  const [tab, setTab] = useState<"preview" | "edit">("preview");
  const [template, setTemplate] = useState("");
  const [showTemplate, setShowTemplate] = useState(false);
  const [minutesBusy, setMinutesBusy] = useState("");
  const [minutesMsg, setMinutesMsg] = useState("");
  const [showTranscript, setShowTranscript] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/meetings/${id}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setLoadError(data.error || "Could not load this meeting");
    setMeeting(data.meeting);
    setChunks(data.chunks);
    nextIndex.current = Math.max(nextIndex.current, ...data.chunks.map((c: Chunk) => c.seq + 1), 0);
    if (data.minutes) {
      setMarkdown(data.minutes.markdown);
      setSavedMarkdown(data.minutes.markdown);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data load
    void load();
    setTemplate(localStorage.getItem("minutes-template") ?? "");
    pipeline.current = new Pipeline(
      id,
      setItems,
      (seq, text, source) => setChunks((cs) => [...cs.filter((c) => c.seq !== seq), { seq, text, source }].sort((a, b) => a.seq - b.seq)),
    );
  }, [id, load]);

  const pending = items.filter((s) => s.status !== "done" && s.status !== "failed").length;
  const failed = items.filter((s) => s.status === "failed");
  const busyAudio = recState !== "idle" || pending > 0;

  // Warn before closing the tab while audio has not been transcribed yet.
  useEffect(() => {
    if (!busyAudio) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [busyAudio]);

  useEffect(() => {
    if (recState !== "recording") return;
    const t = setInterval(() => setElapsed((recorder.current?.elapsedSamples ?? 0) / TARGET_RATE), 500);
    return () => clearInterval(t);
  }, [recState]);

  async function startRecording() {
    setAudioMsg("");
    setBackup(null);
    let block = 0;
    const r = new MeetingRecorder(
      {
        onSegment: (blob) => {
          block++;
          nextIndex.current = pipeline.current!.add({
            blob, label: `Live recording, part ${block}`, uploadType: "audio/wav", tryAs: ["audio/wav"],
            duration: blob.size / (TARGET_RATE * 2), firstSeq: nextIndex.current,
          });
        },
        onLevel: (v) => setLevel(v),
      },
      0,
    );
    try {
      await r.start();
    } catch {
      setAudioMsg("Could not use the microphone. Allow microphone access in the browser and try again.");
      return;
    }
    recorder.current = r;
    setElapsed(0);
    setRecState("recording");
  }

  async function stopRecording() {
    const r = recorder.current;
    if (!r) return;
    setRecState("stopping");
    const backupBlob = await r.stop();
    recorder.current = null;
    setBackup(backupBlob);
    setRecState("idle");
    setLevel(0);
  }

  async function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    // Sort by name so recordings split by the phone (e.g. REC001, REC002) stay in order.
    // Compare names without extensions, so "Meeting.m4a" comes before "Meeting 2.m4a".
    const base = (n: string) => n.replace(/(\.[a-z0-9]{2,4})+$/i, "").trim();
    const files = [...(e.target.files ?? [])].sort((a, b) =>
      base(a.name).localeCompare(base(b.name), undefined, { numeric: true, sensitivity: "base" }));
    e.target.value = "";
    for (const file of files) {
      setAudioMsg(`Checking ${file.name}…`);
      const { duration, hasVideo } = await probeFile(file);
      const types = geminiTypes(file, hasVideo);
      if (types) {
        nextIndex.current = pipeline.current!.add({
          blob: file, label: file.name, uploadType: types.upload, tryAs: types.tryAs, duration, firstSeq: nextIndex.current,
        });
        continue;
      }
      setAudioMsg(`${file.name} ${hasVideo ? "contains video" : "is in a format Gemini can't read"}; extracting the audio…`);
      try {
        const { segments } = await convertToWav(file);
        segments.forEach((blob, i) => {
          nextIndex.current = pipeline.current!.add({
            blob, label: segments.length > 1 ? `${file.name} (part ${i + 1})` : file.name, uploadType: "audio/wav",
            tryAs: ["audio/wav"], duration: blob.size / (TARGET_RATE * 2), firstSeq: nextIndex.current,
          });
        });
      } catch (err) {
        setAudioMsg(`${file.name}: ${(err as Error).message}`);
        return;
      }
    }
    setAudioMsg("");
  }

  async function movePart(index: number, dir: -1 | 1) {
    const order = chunks.map((c) => c.seq);
    const j = index + dir;
    if (j < 0 || j >= order.length) return;
    [order[index], order[j]] = [order[j], order[index]];
    const res = await fetch(`/api/meetings/${id}/order`, { method: "PUT",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ order }) });
    if (res.ok) await load();
    else setAudioMsg("Could not reorder the transcript. Reload the page and try again.");
  }

  async function generateMinutes() {
    if (savedMarkdown && !confirm("Replace the current minutes with a new draft? Your edits will be lost.")) return;
    localStorage.setItem("minutes-template", template);
    setMinutesBusy("Writing minutes… this can take up to a minute.");
    setMinutesMsg("");
    const res = await fetch(`/api/meetings/${id}/minutes`, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ template }) });
    const data = await res.json().catch(() => ({}));
    setMinutesBusy("");
    if (!res.ok) return setMinutesMsg(res.status === 429
      ? "The free AI quota is used up for now. Wait a minute (or until tomorrow if the daily limit is reached) and try again."
      : data.error || "Could not generate minutes");
    setMarkdown(data.markdown);
    setSavedMarkdown(data.markdown);
    setTab("preview");
  }

  async function saveMinutes() {
    setMinutesBusy("Saving…");
    const res = await fetch(`/api/meetings/${id}/minutes`, { method: "PUT",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown }) });
    setMinutesBusy("");
    if (res.ok) {
      setSavedMarkdown(markdown);
      setMinutesMsg("Saved.");
      setTimeout(() => setMinutesMsg(""), 2000);
    } else setMinutesMsg("Could not save. Try again.");
  }

  async function exportWord() {
    const { minutesToDocx } = await import("@/lib/export-docx");
    download(await minutesToDocx(markdown), `${safeName(meeting?.title ?? "minutes")}-minutes.docx`);
  }

  async function deleteMeeting() {
    if (!confirm("Delete this meeting, its transcript and minutes? This cannot be undone.")) return;
    await fetch(`/api/meetings/${id}`, { method: "DELETE" });
    router.push("/");
  }

  if (loadError) return <p className="card text-red-700">{loadError}</p>;
  if (!meeting) return <p className="text-gray-500">Loading…</p>;

  const transcriptText = chunks.map((c) => c.text).join("\n\n");
  const dirty = markdown !== savedMarkdown;

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{meeting.title}</h1>
          <p className="text-sm text-gray-600">
            {meeting.meeting_date}{meeting.location ? ` · ${meeting.location}` : ""}
          </p>
        </div>
        <button className="btn-danger" onClick={deleteMeeting} disabled={busyAudio}>Delete meeting</button>
      </div>

      {/* Step 1: audio */}
      <section className="card no-print space-y-4">
        <h2 className="text-lg font-semibold">1. Record or upload audio</h2>
        <div className="flex flex-wrap items-center gap-3">
          {recState === "idle" && (
            <button className="btn-primary" onClick={startRecording}>● Start recording</button>
          )}
          {recState === "recording" && (
            <button className="btn-secondary" onClick={() => { recorder.current?.pause(); setRecState("paused"); }}>Pause</button>
          )}
          {recState === "paused" && (
            <button className="btn-secondary" onClick={() => { recorder.current?.resume(); setRecState("recording"); }}>Resume</button>
          )}
          {(recState === "recording" || recState === "paused") && (
            <button className="btn-primary" onClick={stopRecording}>■ Stop and finish</button>
          )}
          {recState !== "idle" && (
            <div className="flex items-center gap-3">
              <span className={`h-3 w-3 rounded-full ${recState === "recording" ? "animate-pulse bg-red-600" : "bg-gray-400"}`} />
              <span className="font-mono text-lg">{fmt(elapsed)}</span>
              <div className="h-2 w-32 overflow-hidden rounded bg-gray-200">
                <div className="h-full bg-green-500 transition-all" style={{ width: `${Math.min(100, level * 400)}%` }} />
              </div>
            </div>
          )}
          {recState === "idle" && (
            <label className="btn-secondary cursor-pointer">
              Upload recordings
              <input type="file" multiple accept="audio/*,video/*,.m4a,.mp3,.wav,.aac,.ogg,.webm,.flac" className="hidden"
                onChange={onFiles} />
            </label>
          )}
        </div>
        {recState !== "idle" && (
          <p className="text-sm text-gray-600">
            Keep this tab open and the device plugged in. Audio is sent for transcription every 30 minutes and when you stop.
          </p>
        )}
        {audioMsg && <p className="text-sm text-gray-700">{audioMsg}</p>}
        {items.length > 0 && (
          <ul className="space-y-2 text-sm">
            {items.map((it) => (
              <li key={it.key} className="rounded-lg border border-gray-200 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{it.label}</span>
                  <span className={`shrink-0 text-xs ${it.status === "done" ? "text-green-700" : it.status === "failed" ? "text-red-700" : "text-gray-600"}`}>
                    {it.status === "waiting" && "Waiting"}
                    {it.status === "uploading" && `Uploading ${Math.round(it.progress * 100)}%`}
                    {it.status === "transcribing" && (it.windows > 1 ? `Transcribing ${it.windowsDone + 1} of ${it.windows}…` : "Transcribing… (1–3 min)")}
                    {it.status === "done" && "✓ Transcribed"}
                    {it.status === "failed" && "Failed"}
                  </span>
                </div>
                {(it.status === "uploading" || it.status === "transcribing") && (
                  <div className="mt-1 h-1.5 overflow-hidden rounded bg-gray-200">
                    <div className={`h-full ${it.status === "transcribing" ? "animate-pulse bg-amber-400" : "bg-brand"}`}
                      style={{ width: `${it.status === "uploading" ? it.progress * 100 : 100}%` }} />
                  </div>
                )}
                {it.error && <p className="mt-1 text-xs text-red-700">{it.error}</p>}
              </li>
            ))}
          </ul>
        )}
        {failed.length > 0 && (
          <button className="btn-secondary" onClick={() => pipeline.current?.retryFailed()}>Retry failed</button>
        )}
        {backup && (
          <button className="btn-secondary" onClick={() => download(backup,
            `${safeName(meeting.title)}-recording.${backup.type.includes("mp4") ? "m4a" : "webm"}`)}>
            Download the recording ({(backup.size / 1e6).toFixed(1)} MB)
          </button>
        )}
      </section>

      {/* Transcript */}
      <section className="card no-print">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Transcript</h2>
          <div className="flex gap-2">
            {chunks.length > 0 && (
              <button className="btn-secondary" onClick={() => download(new Blob([transcriptText], { type: "text/plain" }),
                `${safeName(meeting.title)}-transcript.txt`)}>Download</button>
            )}
            <button className="btn-secondary" onClick={() => setShowTranscript(!showTranscript)}>
              {showTranscript ? "Hide" : `Show (${chunks.length} parts)`}
            </button>
          </div>
        </div>
        {showTranscript && (
          <div className="mt-3 max-h-96 space-y-3 overflow-y-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm">
            {chunks.length > 1 && (
              <p className="text-xs text-gray-500">Parts out of order? Use ↑ ↓ to fix them before generating minutes.</p>
            )}
            {chunks.length === 0 ? <p className="text-gray-500">Nothing transcribed yet.</p> : chunks.map((c, i) => (
              <div key={c.seq}>
                <div className="flex items-center gap-2 text-xs font-medium text-gray-400">
                  <span>Part {i + 1}{c.source ? ` · ${c.source}` : ""}</span>
                  {chunks.length > 1 && !busyAudio && (
                    <span className="ml-auto flex gap-1">
                      <button className="rounded border border-gray-300 px-1.5 hover:bg-white disabled:opacity-30" disabled={i === 0}
                        onClick={() => movePart(i, -1)} aria-label="Move part up">↑</button>
                      <button className="rounded border border-gray-300 px-1.5 hover:bg-white disabled:opacity-30" disabled={i === chunks.length - 1}
                        onClick={() => movePart(i, 1)} aria-label="Move part down">↓</button>
                    </span>
                  )}
                </div>
                <p>{c.text}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Step 2: minutes */}
      <section className="card print-area space-y-3">
        <div className="no-print flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">2. Minutes</h2>
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => setShowTemplate(!showTemplate)}>Template</button>
            <button className="btn-primary" onClick={generateMinutes}
              disabled={!!minutesBusy || chunks.length === 0 || pending > 0 || recState !== "idle"}>
              {savedMarkdown ? "Regenerate" : "Generate minutes"}
            </button>
          </div>
        </div>
        {showTemplate && (
          <div className="no-print">
            <label className="label">Your minutes template or house style (optional, saved on this device)</label>
            <textarea className="input font-mono" rows={6} value={template} onChange={(e) => setTemplate(e.target.value)}
              placeholder="Paste your organisation's minutes template or instructions, e.g. 'Use the heading SOLIS HOSPITAL, list action items by department'." />
          </div>
        )}
        {chunks.length === 0 && <p className="no-print text-sm text-gray-500">Record or upload audio first.</p>}
        {(pending > 0 || recState !== "idle") && chunks.length > 0 && (
          <p className="no-print text-sm text-gray-500">You can generate minutes once all audio is transcribed.</p>
        )}
        {minutesBusy && <p className="no-print text-sm text-amber-700">{minutesBusy}</p>}
        {minutesMsg && <p className="no-print text-sm text-gray-700">{minutesMsg}</p>}

        {markdown && (
          <>
            <div className="no-print flex flex-wrap items-center gap-2 border-b border-gray-200 pb-3">
              <button className={tab === "preview" ? "btn-primary" : "btn-secondary"} onClick={() => setTab("preview")}>Preview</button>
              <button className={tab === "edit" ? "btn-primary" : "btn-secondary"} onClick={() => setTab("edit")}>Edit</button>
              <span className="flex-1" />
              {dirty && <button className="btn-primary" onClick={saveMinutes}>Save changes</button>}
              <button className="btn-secondary" onClick={exportWord}>Download Word</button>
              <button className="btn-secondary" onClick={() => window.print()}>Print / Save PDF</button>
              <button className="btn-secondary" onClick={async () => { await navigator.clipboard.writeText(markdown);
                setMinutesMsg("Copied. Paste it into an email or WhatsApp."); }}>Copy text</button>
            </div>
            <p className="no-print text-xs text-gray-500">
              AI-written draft: check names, figures and decisions before sharing.
            </p>
            {tab === "edit" ? (
              <textarea className="input min-h-[60vh] font-mono" value={markdown} onChange={(e) => setMarkdown(e.target.value)} />
            ) : (
              <MinutesPreview markdown={markdown} />
            )}
          </>
        )}
      </section>
    </div>
  );
}

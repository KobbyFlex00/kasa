"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { MeetingRecorder, splitFile, TARGET_RATE } from "@/lib/audio";
import { UploadQueue, type SegmentState } from "@/lib/upload-queue";
import { MinutesPreview } from "./minutes-preview";

type Meeting = { id: string; title: string; meeting_date: string | null; location: string | null;
  attendees: string | null; notes: string | null };
type Chunk = { seq: number; text: string };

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
  const [segments, setSegments] = useState<SegmentState[]>([]);
  const [backup, setBackup] = useState<Blob | null>(null);
  const [audioMsg, setAudioMsg] = useState("");
  const recorder = useRef<MeetingRecorder | null>(null);
  const queue = useRef<UploadQueue | null>(null);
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
    queue.current = new UploadQueue(
      id,
      (q) => setSegments([...q.states.values()].sort((a, b) => a.index - b.index)),
      (seq, text) => setChunks((cs) => [...cs.filter((c) => c.seq !== seq), { seq, text }].sort((a, b) => a.seq - b.seq)),
    );
  }, [id, load]);

  const pending = segments.filter((s) => s.status === "waiting" || s.status === "sending").length;
  const failed = segments.filter((s) => s.status === "failed");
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
    const r = new MeetingRecorder(
      { onSegment: (blob, i) => queue.current?.add(blob, i), onLevel: (v) => setLevel(v) },
      nextIndex.current,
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
    nextIndex.current = Math.max(nextIndex.current, r.nextIndex);
    recorder.current = null;
    setBackup(backupBlob);
    setRecState("idle");
    setLevel(0);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setAudioMsg(`Reading ${file.name}…`);
    try {
      const { segments: segs, seconds } = await splitFile(file);
      const start = nextIndex.current;
      nextIndex.current += segs.length;
      segs.forEach((b, i) => queue.current?.add(b, start + i));
      setAudioMsg(`${file.name}: ${fmt(seconds)} of audio split into ${segs.length} parts. Transcribing…`);
    } catch (err) {
      setAudioMsg((err as Error).message);
    }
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
      ? "The free AI quota is busy. Wait a minute and try again." : data.error || "Could not generate minutes");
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
              Upload a recording
              <input type="file" accept="audio/*,video/*,.m4a,.mp3,.wav,.aac,.ogg,.webm,.amr" className="hidden"
                onChange={onFile} disabled={pending > 0} />
            </label>
          )}
        </div>
        {recState !== "idle" && (
          <p className="text-sm text-gray-600">
            Keep this tab open and the device plugged in. Every 2 minutes of audio is transcribed while you record.
          </p>
        )}
        {audioMsg && <p className="text-sm text-gray-700">{audioMsg}</p>}
        {segments.length > 0 && (
          <div className="text-sm">
            <div className="mb-1 flex flex-wrap gap-1">
              {segments.map((s) => (
                <span key={s.index} title={s.error ?? s.status} className={`h-3 w-6 rounded ${
                  s.status === "done" ? "bg-green-500" : s.status === "failed" ? "bg-red-500"
                    : s.status === "sending" ? "animate-pulse bg-amber-400" : "bg-gray-300"}`} />
              ))}
            </div>
            <p className="text-gray-600">
              {segments.filter((s) => s.status === "done").length} of {segments.length} parts transcribed
              {pending ? " · working…" : ""}
            </p>
            {failed.length > 0 && (
              <p className="mt-1 text-red-700">
                {failed.length} part(s) failed: {failed[0].error}{" "}
                <button className="underline" onClick={() => queue.current?.retryFailed()}>Retry</button>
              </p>
            )}
          </div>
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
            {chunks.length === 0 ? <p className="text-gray-500">Nothing transcribed yet.</p> : chunks.map((c) => (
              <div key={c.seq}>
                <p className="text-xs font-medium text-gray-400">{fmt(c.seq * 120)}</p>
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

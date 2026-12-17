"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export default function NewMeeting() {
  const router = useRouter();
  const [form, setForm] = useState({
    title: "", meeting_date: "", location: "", attendees: "", notes: "",
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default to today's local date after load
    setForm((f) => (f.meeting_date ? f : { ...f, meeting_date: today }));
  }, []);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await fetch("/api/meetings", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(form) });
    const data = await res.json().catch(() => ({}));
    if (res.ok) router.push(`/meetings/${data.id}`);
    else {
      setError(data.error || "Could not create the meeting");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold">New meeting</h1>
      <div>
        <label className="label">Title *</label>
        <input className="input" required maxLength={200} placeholder="e.g. Monthly staff meeting"
          value={form.title} onChange={set("title")} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Date</label>
          <input className="input" type="date" value={form.meeting_date} onChange={set("meeting_date")} />
        </div>
        <div>
          <label className="label">Venue</label>
          <input className="input" placeholder="e.g. Conference room" value={form.location} onChange={set("location")} />
        </div>
      </div>
      <div>
        <label className="label">Attendees</label>
        <textarea className="input" rows={3} placeholder="One name per line, with role if you like"
          value={form.attendees} onChange={set("attendees")} />
        <p className="mt-1 text-xs text-gray-500">Helps the AI spell names correctly and fill in the attendance list.</p>
      </div>
      <div>
        <label className="label">Agenda / notes</label>
        <textarea className="input" rows={3} placeholder="Optional: agenda items or anything the minutes should mention"
          value={form.notes} onChange={set("notes")} />
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <button className="btn-primary" disabled={busy}>{busy ? "Creating…" : "Create and continue"}</button>
    </form>
  );
}

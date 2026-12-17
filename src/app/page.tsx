"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Row = { id: string; title: string; meeting_date: string | null; location: string | null;
  created_at: string; chunk_count: number; has_minutes: boolean };

export default function Home() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/meetings")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "Could not load meetings");
        setRows(d.meetings);
      })
      .catch((e) => setError(e.message));
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Meetings</h1>
        <p className="text-sm text-gray-600">Record a meeting or upload a recording, then generate minutes to share.</p>
      </div>
      {error && <p className="card text-red-700">{error}</p>}
      {rows === null && !error && <p className="text-gray-500">Loading…</p>}
      {rows?.length === 0 && (
        <div className="card text-center">
          <p className="mb-3 text-gray-600">No meetings yet.</p>
          <Link href="/meetings/new" className="btn-primary">Start your first meeting</Link>
        </div>
      )}
      <ul className="space-y-2">
        {rows?.map((m) => (
          <li key={m.id}>
            <Link href={`/meetings/${m.id}`} className="card flex items-center justify-between hover:border-brand">
              <div>
                <p className="font-medium">{m.title}</p>
                <p className="text-sm text-gray-500">
                  {m.meeting_date ?? new Date(m.created_at).toLocaleDateString()}
                  {m.location ? ` · ${m.location}` : ""}
                </p>
              </div>
              <span className={`rounded-full px-2 py-1 text-xs ${m.has_minutes ? "bg-green-100 text-green-800"
                : m.chunk_count ? "bg-amber-100 text-amber-800" : "bg-gray-100 text-gray-600"}`}>
                {m.has_minutes ? "Minutes ready" : m.chunk_count ? "Transcribed" : "No audio yet"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

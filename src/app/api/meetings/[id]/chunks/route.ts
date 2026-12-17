// Receives one ~2-minute WAV segment, transcribes it with Gemini and stores the text.
// Segments are small on purpose: they stay under Vercel's 4.5 MB request limit.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { generate, transcriptionPrompt } from "@/lib/gemini";
import { errorResponse, isUuid } from "@/lib/http";

const MAX_BYTES = 4_400_000;
const ALLOWED = new Set(["audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/flac", "audio/aac"]);

export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/chunks">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const seq = Number(new URL(request.url).searchParams.get("seq"));
  if (!Number.isInteger(seq) || seq < 0 || seq > 100_000) {
    return NextResponse.json({ error: "Invalid seq" }, { status: 400 });
  }
  const mime = (request.headers.get("content-type") || "").split(";")[0].trim();
  if (!ALLOWED.has(mime)) return NextResponse.json({ error: "Unsupported audio type" }, { status: 415 });

  try {
    const audio = Buffer.from(await request.arrayBuffer());
    if (audio.length === 0 || audio.length > MAX_BYTES) {
      return NextResponse.json({ error: "Audio segment is empty or too large" }, { status: 413 });
    }

    const db = sql();
    const exists = (await db`SELECT 1 FROM meetings WHERE id = ${id}`) as unknown[];
    if (!exists.length) return NextResponse.json({ error: "Not found" }, { status: 404 });

    // Idempotent: a retried segment that was already transcribed is not sent to Gemini again.
    const done = (await db`SELECT text FROM transcript_chunks WHERE meeting_id = ${id} AND seq = ${seq}`) as { text: string }[];
    if (done[0]) return NextResponse.json({ seq, text: done[0].text });

    const prev = (await db`SELECT text FROM transcript_chunks WHERE meeting_id = ${id} AND seq < ${seq}
                           ORDER BY seq DESC LIMIT 1`) as { text: string }[];
    const tail = prev[0]?.text.slice(-600) ?? "";

    const text = await generate([
      { inline_data: { mime_type: mime === "audio/x-wav" ? "audio/wav" : mime, data: audio.toString("base64") } },
      { text: transcriptionPrompt(tail) },
    ]);

    await db`INSERT INTO transcript_chunks (meeting_id, seq, text) VALUES (${id}, ${seq}, ${text || "[no speech]"})
             ON CONFLICT (meeting_id, seq) DO NOTHING`;
    await db`UPDATE meetings SET updated_at = now() WHERE id = ${id}`;
    return NextResponse.json({ seq, text });
  } catch (err) {
    return errorResponse(err);
  }
}

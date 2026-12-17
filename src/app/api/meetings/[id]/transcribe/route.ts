// Transcribes an uploaded recording (or one time window of it) and stores the text as one transcript part.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { deleteFile, generate, GeminiError, transcriptionPrompt, waitForFile } from "@/lib/gemini";
import { errorResponse, isUuid } from "@/lib/http";

export const maxDuration = 300;

const FILE_NAME = /^files\/[a-z0-9-]{1,64}$/;

export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/transcribe">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const fileName = typeof body.fileName === "string" && FILE_NAME.test(body.fileName) ? body.fileName : null;
  const seq = Number(body.seq);
  const start = Number(body.start);
  const end = Number(body.end);
  const mimeTypes: string[] = Array.isArray(body.mimeTypes)
    ? body.mimeTypes.filter((m: unknown) => typeof m === "string" && /^(audio|video)\/[\w.+-]+$/.test(m)).slice(0, 4)
    : [];
  if (!fileName || !mimeTypes.length || !Number.isInteger(seq) || seq < 0 || seq > 100_000) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const source = typeof body.source === "string" ? body.source.slice(0, 200) : null;
  const range = Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : undefined;

  try {
    const db = sql();
    const exists = (await db`SELECT 1 FROM meetings WHERE id = ${id}`) as unknown[];
    if (!exists.length) return NextResponse.json({ error: "Not found" }, { status: 404 });

    // Idempotent: a retried part that is already stored is not sent to Gemini again.
    const done = (await db`SELECT text FROM transcript_chunks WHERE meeting_id = ${id} AND seq = ${seq}`) as { text: string }[];
    if (!done[0]) {
      const file = await waitForFile(fileName);
      const prev = (await db`SELECT text FROM transcript_chunks WHERE meeting_id = ${id} AND seq < ${seq}
                             ORDER BY seq DESC LIMIT 1`) as { text: string }[];
      const prompt = transcriptionPrompt(prev[0]?.text.slice(-600) ?? "", range);

      // Some containers (e.g. .m4a / audio-only .mp4) go by several names; try each until Gemini accepts one.
      let text: string | null = null;
      let lastError: unknown;
      for (const mime of mimeTypes) {
        try {
          text = await generate([{ file_data: { mime_type: mime, file_uri: file.uri } }, { text: prompt }]);
          break;
        } catch (err) {
          lastError = err;
          if (!(err instanceof GeminiError) || err.status === 429 || !/mime|format|unsupported/i.test(err.message)) throw err;
        }
      }
      if (text === null) throw lastError;

      await db`INSERT INTO transcript_chunks (meeting_id, seq, text, source) VALUES (${id}, ${seq}, ${text || "[no speech]"}, ${source})
               ON CONFLICT (meeting_id, seq) DO NOTHING`;
      await db`UPDATE meetings SET updated_at = now() WHERE id = ${id}`;
    }

    // Once the last window of a file is transcribed, remove the audio from Google's storage.
    if (body.last === true) await deleteFile(fileName);

    const row = (await db`SELECT text, source FROM transcript_chunks WHERE meeting_id = ${id} AND seq = ${seq}`) as { text: string; source: string | null }[];
    return NextResponse.json({ seq, text: row[0]?.text ?? "", source: row[0]?.source ?? null });
  } catch (err) {
    return errorResponse(err);
  }
}

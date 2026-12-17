import { NextResponse } from "next/server";
import { sql, type Meeting } from "@/lib/db";
import { MODEL, generate, minutesPrompt } from "@/lib/gemini";
import { cleanText, errorResponse, isUuid } from "@/lib/http";

export const maxDuration = 300;

// Generate minutes from the stored transcript.
export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/minutes">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    const db = sql();
    const meetings = (await db`SELECT title, meeting_date::text, location, attendees, notes
                               FROM meetings WHERE id = ${id}`) as Meeting[];
    const m = meetings[0];
    if (!m) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const chunks = (await db`SELECT text FROM transcript_chunks WHERE meeting_id = ${id} ORDER BY seq`) as { text: string }[];
    const transcript = chunks.map((c) => c.text).filter((t) => t !== "[no speech]").join("\n");
    if (!transcript.trim()) {
      return NextResponse.json({ error: "There is no transcript yet. Record or upload audio first." }, { status: 400 });
    }

    const markdown = await generate(
      [{ text: minutesPrompt({ title: m.title, date: m.meeting_date, location: m.location, attendees: m.attendees,
          notes: m.notes, template: cleanText(body.template, 20000), transcript }) }],
      { temperature: 0.3 },
    );
    const cleaned = markdown.replace(/^```(?:markdown)?\s*/i, "").replace(/```\s*$/, "").trim();

    await db`INSERT INTO minutes (meeting_id, markdown, model) VALUES (${id}, ${cleaned}, ${MODEL})
             ON CONFLICT (meeting_id) DO UPDATE SET markdown = EXCLUDED.markdown, model = EXCLUDED.model, updated_at = now()`;
    return NextResponse.json({ markdown: cleaned, model: MODEL });
  } catch (err) {
    return errorResponse(err);
  }
}

// Save the organiser's edits.
export async function PUT(request: Request, ctx: RouteContext<"/api/meetings/[id]/minutes">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    const markdown = typeof body.markdown === "string" ? body.markdown.slice(0, 200_000) : null;
    if (markdown === null) return NextResponse.json({ error: "markdown is required" }, { status: 400 });
    const rows = (await sql()`
      INSERT INTO minutes (meeting_id, markdown, model)
      SELECT ${id}, ${markdown}, 'edited' WHERE EXISTS (SELECT 1 FROM meetings WHERE id = ${id})
      ON CONFLICT (meeting_id) DO UPDATE SET markdown = EXCLUDED.markdown, updated_at = now()
      RETURNING meeting_id`) as unknown[];
    if (!rows.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

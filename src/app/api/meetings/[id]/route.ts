import { NextResponse } from "next/server";
import { sql, type Chunk, type Meeting, type Minutes } from "@/lib/db";
import { cleanDate, cleanText, errorResponse, isUuid } from "@/lib/http";

export async function GET(_req: Request, ctx: RouteContext<"/api/meetings/[id]">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const db = sql();
    const [meetings, chunks, minutes] = await Promise.all([
      db`SELECT id, title, meeting_date::text, location, attendees, notes, created_at, updated_at
         FROM meetings WHERE id = ${id}` as unknown as Promise<Meeting[]>,
      db`SELECT seq, text, source, created_at FROM transcript_chunks
         WHERE meeting_id = ${id} ORDER BY seq` as unknown as Promise<Chunk[]>,
      db`SELECT markdown, model, updated_at FROM minutes WHERE meeting_id = ${id}` as unknown as Promise<Minutes[]>,
    ]);
    if (!meetings[0]) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ meeting: meetings[0], chunks, minutes: minutes[0] ?? null });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(request: Request, ctx: RouteContext<"/api/meetings/[id]">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    const title = cleanText(body.title, 200);
    if (!title) return NextResponse.json({ error: "Title is required" }, { status: 400 });
    const rows = (await sql()`
      UPDATE meetings SET title = ${title}, meeting_date = ${cleanDate(body.meeting_date)},
        location = ${cleanText(body.location, 200)}, attendees = ${cleanText(body.attendees, 5000)},
        notes = ${cleanText(body.notes, 5000)}, updated_at = now()
      WHERE id = ${id} RETURNING id`) as unknown[];
    if (!rows.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(_req: Request, ctx: RouteContext<"/api/meetings/[id]">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    await sql()`DELETE FROM meetings WHERE id = ${id}`;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

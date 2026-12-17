import { NextResponse } from "next/server";
import { sql, type Meeting } from "@/lib/db";
import { cleanDate, cleanText, errorResponse } from "@/lib/http";

export async function GET() {
  try {
    const rows = (await sql()`
      SELECT m.id, m.title, m.meeting_date::text, m.location, m.created_at,
             (SELECT count(*)::int FROM transcript_chunks c WHERE c.meeting_id = m.id) AS chunk_count,
             EXISTS (SELECT 1 FROM minutes n WHERE n.meeting_id = m.id) AS has_minutes
      FROM meetings m ORDER BY m.created_at DESC LIMIT 200`) as unknown[];
    return NextResponse.json({ meetings: rows });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const title = cleanText(body.title, 200);
    if (!title) return NextResponse.json({ error: "Title is required" }, { status: 400 });
    const rows = (await sql()`
      INSERT INTO meetings (title, meeting_date, location, attendees, notes)
      VALUES (${title}, ${cleanDate(body.meeting_date)}, ${cleanText(body.location, 200)},
              ${cleanText(body.attendees, 5000)}, ${cleanText(body.notes, 5000)})
      RETURNING id`) as Pick<Meeting, "id">[];
    return NextResponse.json({ id: rows[0].id }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

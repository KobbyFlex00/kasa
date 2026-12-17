// Reorders a meeting's transcript parts, e.g. when recordings were uploaded in the wrong order.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { errorResponse, isUuid } from "@/lib/http";

export async function PUT(request: Request, ctx: RouteContext<"/api/meetings/[id]/order">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    const order: unknown = body.order;
    const db = sql();
    const rows = (await db`SELECT seq FROM transcript_chunks WHERE meeting_id = ${id} ORDER BY seq`) as { seq: number }[];
    const current = rows.map((r) => r.seq);
    // `order` must list every existing part exactly once, in the new order.
    if (!Array.isArray(order) || order.length !== current.length ||
        [...order].sort((a, b) => a - b).some((v, i) => v !== current[i])) {
      return NextResponse.json({ error: "Order must list every transcript part once" }, { status: 400 });
    }
    const olds = order as number[];
    const news = olds.map((_, i) => i);
    // Two steps in one transaction so renumbering never collides with the primary key.
    await db.transaction([
      db`UPDATE transcript_chunks SET seq = seq + 1000000 WHERE meeting_id = ${id}`,
      db`UPDATE transcript_chunks t SET seq = m.new
         FROM unnest(${olds}::int[], ${news}::int[]) AS m(old, new)
         WHERE t.meeting_id = ${id} AND t.seq = m.old + 1000000`,
    ]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

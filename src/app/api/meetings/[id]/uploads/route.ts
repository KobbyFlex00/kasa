// Starts a direct browser-to-Gemini upload for one recording and returns the upload URL.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { startUpload } from "@/lib/gemini";
import { errorResponse, isUuid } from "@/lib/http";

const MAX_BYTES = 2_000_000_000; // Gemini Files API limit (2 GB)

export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/uploads">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    const size = Number(body.size);
    const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
    if (!Number.isInteger(size) || size <= 0 || size > MAX_BYTES) {
      return NextResponse.json({ error: "File is empty or larger than 2 GB" }, { status: 413 });
    }
    if (!/^(audio|video)\/[\w.+-]+$/.test(mimeType)) {
      return NextResponse.json({ error: "Only audio files can be uploaded" }, { status: 415 });
    }
    const exists = (await sql()`SELECT 1 FROM meetings WHERE id = ${id}`) as unknown[];
    if (!exists.length) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const uploadUrl = await startUpload({
      size,
      mimeType,
      displayName: `kasa-${id}`,
      origin: request.headers.get("origin") ?? new URL(request.url).origin,
    });
    return NextResponse.json({ uploadUrl });
  } catch (err) {
    return errorResponse(err);
  }
}

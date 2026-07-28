import { NextRequest, NextResponse } from "next/server";
import { kvLpush } from "@/lib/kv";

// Fire-and-forget landing-page telemetry. When someone pastes a Spotify
// artist URL on the landing page, we log the artistId + timestamp to a
// KV list so the daily ops digest can report "N URLs entered yesterday."
//
// No auth — the caller is anyone on the landing page. Body is a single
// artistId string; anything else is dropped without erroring so a bad
// client can't spam logs with junk payloads.
//
// Stored as `helm:ops:url_entries` (LPUSH — newest first). The digest
// reads with kvLrange and filters to the target window.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const artistId = typeof body?.artistId === "string" ? body.artistId.trim() : "";
  if (!artistId || !/^[A-Za-z0-9]{16,32}$/.test(artistId)) {
    return NextResponse.json({ ok: false }, { status: 200 });
  }
  await kvLpush("helm:ops:url_entries", {
    artistId,
    at: new Date().toISOString(),
  });
  return NextResponse.json({ ok: true });
}

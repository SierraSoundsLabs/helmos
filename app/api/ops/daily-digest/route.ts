// Daily ops digest — the CEO/CPO loop's morning heartbeat.
//
// Runs on a Vercel cron (see vercel.json). Reads the last 24h from KV,
// pulls a few Stripe deltas, and emails the founder a compact summary.
//
// Auth: standard CRON_SECRET Bearer check (same pattern as
// /api/recovery/cron and /api/agent/run).
//
// Scope discipline (per CLAUDE.md, minimum viable):
//   - New artist signups yesterday (helm:user:*:profile with fresh createdAt)
//   - Spotify URLs entered yesterday (helm:ops:url_entries LPUSHed by
//     /api/ops/log-url-entry)
//   - Active paid Stripe subscription count (single snapshot number)
//
// Explicitly out of scope for v1 (add when needed):
//   - Churn breakdown, per-artist deltas, error-rate tallies, LLM insights.

import { NextRequest, NextResponse } from "next/server";
import { kvGet, kvKeys, kvLrange, kvSet } from "@/lib/kv";
import { sendEmail } from "@/lib/email";
import type { UserProfile } from "@/lib/tasks";

export const maxDuration = 60;

const DIGEST_RECIPIENT = process.env.OPS_DIGEST_EMAIL || "rory@goodmornmusic.com";
const STRIPE_KEY = process.env.STRIPE_SECRET_KEY || "";

interface UrlEntry {
  artistId: string;
  at: string;
}

interface DigestSignup {
  artistName: string;
  artistId: string;
  email: string;
  createdAt: string;
  goals: string[];
}

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization") || "";
  const expected = `Bearer ${process.env.CRON_SECRET}`;
  if (!process.env.CRON_SECRET || auth !== expected) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = Date.now();
  const cutoff = now - 24 * 60 * 60 * 1000;

  // ── Signups in the last 24h ────────────────────────────────────────
  const profileKeys = await kvKeys("helm:user:*:profile");
  const profiles = await Promise.all(
    profileKeys.map((k) => kvGet<UserProfile>(k))
  );
  const signups: DigestSignup[] = profiles
    .filter((p): p is UserProfile => !!p && !!p.createdAt)
    .filter((p) => new Date(p.createdAt).getTime() >= cutoff)
    .map((p) => ({
      artistName: p.artistName || "(unnamed)",
      artistId: p.artistId || "",
      email: p.email || "",
      createdAt: p.createdAt,
      goals: p.goals || [],
    }))
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

  // ── Spotify URL entries in the last 24h ────────────────────────────
  // Pull up to 500; anything beyond that in one day is unusual, and if
  // we hit that cap we've got bigger news to report anyway.
  const rawEntries = await kvLrange<UrlEntry>("helm:ops:url_entries", 0, 499);
  const entries = rawEntries.filter(
    (e) => e?.at && new Date(e.at).getTime() >= cutoff
  );
  const uniqueArtistIds = new Set(entries.map((e) => e.artistId));

  // ── Active paid subs (one number, no per-customer breakdown) ───────
  let activeSubs: number | null = null;
  if (STRIPE_KEY) {
    try {
      const res = await fetch(
        "https://api.stripe.com/v1/subscriptions?status=active&limit=100",
        { headers: { Authorization: `Bearer ${STRIPE_KEY}` } }
      );
      if (res.ok) {
        const data = await res.json();
        activeSubs = Array.isArray(data.data) ? data.data.length : null;
      }
    } catch {
      activeSubs = null;
    }
  }

  // ── Compose the email ──────────────────────────────────────────────
  const yesterday = new Date(cutoff).toISOString().slice(0, 10);
  const subject = `Helm Daily · ${yesterday} · ${signups.length} signup${signups.length === 1 ? "" : "s"} · ${entries.length} URL${entries.length === 1 ? "" : "s"}`;

  const html = renderDigestHtml({
    yesterday,
    signups,
    entries,
    uniqueArtistIdCount: uniqueArtistIds.size,
    activeSubs,
  });
  const text = renderDigestText({
    yesterday,
    signups,
    entries,
    uniqueArtistIdCount: uniqueArtistIds.size,
    activeSubs,
  });

  const sendResult = await sendEmail({
    from: "helm@helmos.co",
    to: DIGEST_RECIPIENT,
    subject,
    html,
    text,
  });

  // Store the last-run summary so a future weekly retro can read a
  // week's worth of digests without re-scanning KV every time.
  await kvSet(
    `helm:ops:digest:${yesterday}`,
    { yesterday, signups, entries, activeSubs, sentAt: new Date().toISOString() },
    60 * 60 * 24 * 60 // keep 60 days
  );

  return NextResponse.json({
    ok: true,
    yesterday,
    signups: signups.length,
    urlEntries: entries.length,
    uniqueArtists: uniqueArtistIds.size,
    activeSubs,
    emailed: !!sendResult,
    to: DIGEST_RECIPIENT,
  });
}

// ── HTML renderer ────────────────────────────────────────────────────

function renderDigestHtml(d: {
  yesterday: string;
  signups: DigestSignup[];
  entries: UrlEntry[];
  uniqueArtistIdCount: number;
  activeSubs: number | null;
}): string {
  const signupRows = d.signups.length
    ? d.signups
        .map(
          (s) => `
        <tr>
          <td style="padding:8px 12px;border-top:1px solid #1e1e1e;color:#fff;font-weight:600;">${escape(s.artistName)}</td>
          <td style="padding:8px 12px;border-top:1px solid #1e1e1e;color:#888;font-size:13px;">${escape(s.email || "—")}</td>
          <td style="padding:8px 12px;border-top:1px solid #1e1e1e;color:#666;font-family:monospace;font-size:11px;">${escape(s.artistId)}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="3" style="padding:16px;color:#666;text-align:center;">No new signups yesterday.</td></tr>`;

  const entryRows = d.entries.length
    ? d.entries
        .slice(0, 30)
        .map(
          (e) => `
        <tr>
          <td style="padding:6px 12px;border-top:1px solid #1e1e1e;color:#aaa;font-family:monospace;font-size:11px;">${escape(e.artistId)}</td>
          <td style="padding:6px 12px;border-top:1px solid #1e1e1e;color:#666;font-size:11px;">${escape(e.at.slice(11, 16))} UTC</td>
        </tr>`
        )
        .join("") +
      (d.entries.length > 30
        ? `<tr><td colspan="2" style="padding:8px 12px;color:#666;font-size:11px;">+ ${d.entries.length - 30} more…</td></tr>`
        : "")
    : `<tr><td colspan="2" style="padding:16px;color:#666;text-align:center;">No Spotify URLs entered yesterday.</td></tr>`;

  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#0a0a0a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a;padding:32px 16px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #1e1e1e;border-radius:12px;max-width:560px;">
        <tr><td style="padding:24px 24px 8px;">
          <p style="margin:0;font-size:11px;font-weight:600;color:#a5b4fc;text-transform:uppercase;letter-spacing:0.1em;">Helm Daily · ${escape(d.yesterday)}</p>
          <p style="margin:4px 0 0;font-size:22px;font-weight:700;color:#fff;">${d.signups.length} signup${d.signups.length === 1 ? "" : "s"} · ${d.entries.length} URL${d.entries.length === 1 ? "" : "s"}</p>
          <p style="margin:4px 0 0;font-size:13px;color:#888;">${d.uniqueArtistIdCount} unique artist${d.uniqueArtistIdCount === 1 ? "" : "s"} looked up${d.activeSubs !== null ? ` · ${d.activeSubs} active sub${d.activeSubs === 1 ? "" : "s"}` : ""}</p>
        </td></tr>

        <tr><td style="padding:16px 24px 4px;">
          <p style="margin:0;font-size:11px;font-weight:600;color:#666;text-transform:uppercase;letter-spacing:0.1em;">Signups (last 24h)</p>
        </td></tr>
        <tr><td style="padding:0 12px 16px;">
          <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;">
            ${signupRows}
          </table>
        </td></tr>

        <tr><td style="padding:16px 24px 4px;">
          <p style="margin:0;font-size:11px;font-weight:600;color:#666;text-transform:uppercase;letter-spacing:0.1em;">Spotify URLs entered (last 24h)</p>
        </td></tr>
        <tr><td style="padding:0 12px 24px;">
          <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;">
            ${entryRows}
          </table>
        </td></tr>

        <tr><td style="padding:16px 24px 24px;border-top:1px solid #1e1e1e;">
          <p style="margin:0;font-size:11px;color:#555;">Generated by /api/ops/daily-digest. Prev day's digests archived at helm:ops:digest:{date} for weekly retro.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

function renderDigestText(d: {
  yesterday: string;
  signups: DigestSignup[];
  entries: UrlEntry[];
  uniqueArtistIdCount: number;
  activeSubs: number | null;
}): string {
  const signupLines = d.signups.length
    ? d.signups.map((s) => `  • ${s.artistName}  ${s.email || "—"}  ${s.artistId}`).join("\n")
    : "  (none)";
  const entryLines = d.entries.length
    ? d.entries.slice(0, 30).map((e) => `  • ${e.artistId}  ${e.at.slice(11, 16)}Z`).join("\n") +
      (d.entries.length > 30 ? `\n  + ${d.entries.length - 30} more…` : "")
    : "  (none)";
  return `Helm Daily · ${d.yesterday}
${d.signups.length} signup(s) · ${d.entries.length} URL(s) · ${d.uniqueArtistIdCount} unique artist(s)${d.activeSubs !== null ? ` · ${d.activeSubs} active sub(s)` : ""}

SIGNUPS (last 24h):
${signupLines}

SPOTIFY URLs ENTERED (last 24h):
${entryLines}
`;
}

function escape(s: string): string {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

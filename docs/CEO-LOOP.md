# CEO / CPO Loop Protocol

The operating protocol Claude uses to keep Helm improving without daily human intervention.

**Author:** Rory Felton (founder) + Claude (CTO / de facto CPO)
**Status:** Live — v1 as of 2026-07-14.

---

## The loop, applied at every scale

```
DISCOVER  →  work out what needs doing
PLAN      →  decide how to do it
EXECUTE   →  do the work
VERIFY    →  prove it against the goal, independently
ITERATE   →  feed the result back in and repeat
```

Applied per-task (every PR), per-day (the ops digest), per-week (retro).

---

## Cadences

### Every dashboard load — per artist

- `/api/helm/brief` recomputes the ranked "next action" for that artist
- Live since PR #9 (Daily Brief card) + PR #13 (SoundExchange rank)

### Daily 12:00 UTC — Ops digest

- **Job:** `/api/ops/daily-digest` (Vercel cron, registered in `vercel.json`)
- **Reads:** `helm:user:*:profile` (signups), `helm:ops:url_entries` (landing URL log), Stripe `/subscriptions?status=active` (sub count)
- **Emails:** `OPS_DIGEST_EMAIL` env var (defaults to `rory@goodmornmusic.com`)
- **Persists:** Each day's numbers to `helm:ops:digest:{YYYY-MM-DD}` (60-day TTL) so a weekly retro can read a week of history without re-scanning KV

### Weekly Monday 8:00 UTC — Retro (TBD)

- Reads the last 7 daily-digest snapshots from KV
- Compares week-over-week: signups, URL entries, active subs
- Names one experiment to run this week
- Appends to `docs/ENGINEERING-LOG.md`

### Per PR / per code change — Verify gate

Before saying "done":
1. State the success criterion in writing
2. Prove it against live state (not just build passes)
3. If the change touches auth or session code, additionally test **cold login AND existing-session behavior** — HMAC-signed session cookies survive code changes and can mask regressions

---

## Boundaries — what the loop will NOT do autonomously

Hard-coded, non-negotiable inside the loop:

- Merge PRs to main
- Send 1:1 emails as the founder
- Post publicly under founder personal accounts
- Spend money
- Change pricing
- Reply to a paying customer's support email autonomously
- Sign anything legal
- Touch `.env*`, `/api/stripe/webhook`, `/api/account/delete`

---

## Lessons banked into the loop

Each item was learned from a real incident and now shapes future work.

### 2026-07-14 — Session cache invalidation
After a founder-bypass auth fix (PR #14 → PR #15), the founder's browser still held a pre-fix session cookie that carried empty artistId. The server-side fix was correct but the user path was still broken. **Added to verify protocol:** after any auth/session change, explicitly verify cold-login behavior on a fresh session, not just the fix's target case.

### 2026-07-14 — Assumption vs. verification on live state
While diagnosing the founder login, initial pull ("no paid Stripe session") was based on a customer-only check without fetching subscriptions or checkout sessions. Led to an over-corrective fix. **Rule:** for any claim about live 3rd-party state (Stripe, Resend, Spotify, Hunter), pull the specific endpoint that proves the claim — not an adjacent one.

### 2026-06-04 — Live-check API params instead of assuming
SoundExchange helper initially requested `number: 1` to "save data" on a count-only call — SoundExchange rejects anything below 10 with a 422. **Rule:** first live-call any new external API before optimizing request shape.

---

## Growth signals the loop watches

| Signal | Source | Alert if |
|---|---|---|
| Signups yesterday | `helm:user:*:profile.createdAt` | 0 for 3 consecutive days |
| URL entries yesterday | `helm:ops:url_entries` | 0 for 3 consecutive days |
| URL→signup conversion | (entries) / (signups) | < 3% over rolling 7d |
| Active paid subs | Stripe `/subscriptions?status=active` | Any net decrease |
| Founder auth working | `/api/auth/password` login response | ≠ 200 for founder email |

(Alerts not yet automated — the daily digest gives the numbers; retro is where triggers get set.)

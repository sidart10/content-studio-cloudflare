# Content Studio — Cloudflare Workers Companion App

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/sidart10/content-studio-cloudflare)
<a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue.svg" alt="License: GNU AGPLv3" /></a>

Self-hosted, mobile-first companion dashboard for **[Content Studio](https://github.com/sidart10/content-studio-marketplace)** running entirely on your own Cloudflare account (**Workers + D1 + R2 + Cloudflare Access** — fits inside Cloudflare's free tier for solo creators).

<p align="center">
  <img src="assets/preview.png" alt="Content Studio Cloudflare Companion App Preview" width="100%" />
</p>

## What It Gives You

- **Board & Inbox:** Track every video from Research and Script through Visuals, Edit, Package, and Ready to post, with one Inbox queue for items waiting on you.
- **Schedule & Ideas:** Capture ideas on your phone, see your monthly TOFU/MOFU/BOFU schedule, and preview drafts in platform-native layout.
- **Make (Beat-Level Cut Review):** Watch vertical Shorts and long-form cuts on mobile or desktop, tap any beat to leave timed voice/text notes, and pull notes straight back into your AI agent via `cs studio pull`.
- **Numbers, Graph & Notifications:** Track 24-hour, 7-day, and 28-day checkpoints alongside your local release ledger, explore topic/project connections (Cytoscape.js), and opt into Web Push alerts and short-lived media share links (`ig-share-links`).
- **Zero SaaS lock-in:** Your videos, D1 rows, and R2 media stay inside your own Cloudflare account behind Cloudflare Access.

```mermaid
flowchart LR
    CLI["Local Workspace (cs studio status/push/pull)"] -->|"CF-Access-Client-Id + CF-Access-Client-Secret"| WORKER["Cloudflare Worker"]
    PHONE["Phone / Browser (Cloudflare Access Owner Login)"] --> WORKER
    WORKER --> D1["Cloudflare D1 (Projects, Beats, Notes, Approvals)"]
    WORKER --> R2["Cloudflare R2 (Cut Previews & Media)"]
```

## Quick Deploy (1-Click)

1. Click **Deploy to Cloudflare** above to fork and provision the Worker, D1 database, and R2 media bucket on your Cloudflare account.
2. Protect the Worker hostname with **Cloudflare Access** (Zero Trust -> Access -> Applications -> Self-hosted):
   - Add an **Allow** policy for your creator login (`OWNER_EMAIL`).
   - Create a **Service Token** (`STUDIO_ACCESS_CLIENT_ID` and `STUDIO_ACCESS_CLIENT_SECRET`) and add a **Service Auth** policy for CLI/agent access.
3. Set `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `OWNER_EMAIL`, and `CREATOR_TIMEZONE` in `wrangler.jsonc` (or Worker vars).
4. Optional Web Push notifications: run `node scripts/vapid.mjs` and store `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` via `wrangler secret put` plus `VAPID_SUBJECT` (`https://<your-worker>.workers.dev`).

## Environment Variables & Secrets

| Name | Kind | Required | Purpose |
|---|---|---|---|
| `ACCESS_TEAM_DOMAIN` | Var | Yes | Your Cloudflare Zero Trust team domain (`<team>.cloudflareaccess.com`) |
| `ACCESS_AUD` | Var | Yes | Cloudflare Access Application Audience tag for JWT verification |
| `OWNER_EMAIL` | Var | Yes | Creator email allowed to open the app and record approvals |
| `CREATOR_TIMEZONE` | Var | Optional | IANA timezone for quiet hours and watchdog schedule (default: `Etc/UTC`) |
| `ENABLE_AGENTS_BOARD` | Var | Optional | Set to `1` to enable the optional Agents board tab and board-task actions (default: `0`) |
| `VAPID_PUBLIC_KEY` | Secret | Optional | Web Push VAPID public key (`node scripts/vapid.mjs`) |
| `VAPID_PRIVATE_KEY` | Secret | Optional | Web Push VAPID private key (`node scripts/vapid.mjs`) |
| `VAPID_SUBJECT` | Var | Optional | Web Push contact URI (`https://<your-worker>.workers.dev`) |

Local CLI credentials (stored in your local workspace `.env` or keychain — never committed):

| Name | Required | Purpose |
|---|---|---|
| `STUDIO_URL` | Yes | Deployed Studio Worker origin (`https://<your-worker>.workers.dev`) |
| `STUDIO_ACCESS_CLIENT_ID` | Yes | Cloudflare Access service token client ID (`CF-Access-Client-Id` header) |
| `STUDIO_ACCESS_CLIENT_SECRET` | Yes | Cloudflare Access service token client secret (`CF-Access-Client-Secret` header) |

## Manual Deploy

```bash
npm install --legacy-peer-deps
npx wrangler d1 create content-studio
# Paste the returned database_id into wrangler.jsonc
npx wrangler d1 migrations apply content-studio --remote
npx wrangler r2 bucket create content-studio-media
# Optional Web Push secrets:
node scripts/vapid.mjs
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npm run deploy
# Optional public share worker for staged media links:
npm run deploy:share
```

## Connect Your Local Content Studio CLI

In your local workspace terminal (never paste secrets into agent chat):

```bash
cs connect studio
# Or configure keys directly:
cs keys set studio
cs studio status
cs studio push --dry-run
cs studio pull
```

> Part of **[Content Studio Marketplace](https://github.com/sidart10/content-studio-marketplace)** — install the `content-studio` plugin for guided `cs connect studio` workflows.

## License

[GNU AGPLv3](LICENSE) (`AGPL-3.0-only`) — see [LICENSE](LICENSE), [LICENSE.md](LICENSE.md), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

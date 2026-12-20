# Pulse Analytics

Privacy-first web analytics with lead capture and AI/MCP-readable insights, for small businesses and agencies.

The numbers are only useful when collection is honest: one pageview per navigation, retries that do not duplicate, bots excluded, and reports that use the project's timezone.

## Product workflow

```text
Create project → install tracking script → collect validated events → persist history → inspect dashboard → export or investigate a trend
```

## Verification status

P0 collection and reporting fixes live on branch `fix/trustworthy-analytics`. Do not treat `main` as production-ready until that branch is reviewed and deployed. Historical cleanup is a dry-run script (`npx tsx scripts/repair-history.ts`); `--apply` needs an explicit owner OK.

## Quick Start

```bash
npm install
cp .env.example .env
# Edit .env. Local docker-compose maps Postgres to 5433 and Redis to 16379.
docker compose up -d
npm run dev
npx vite
```

Set `IDENTITY_PEPPER` in production. Without it the server hashes visitor ids with `JWT_SECRET` and logs a warning, so rotating the JWT secret would reset every visitor. On an existing deployment, set it to the current `JWT_SECRET` value, or every visitor id changes.

## Architecture

```
User's Website → <script src="/t.js" data-id="snippet_id">
                        ↓
              POST /api/collect
                        ↓
              Redis Stream → ingest worker → partitioned events
                        ↓
              rollup worker → sessions + daily tables
                        ↓
              Dashboard /api/analytics/*   MCP /mcp   /api/v1
```

## Deploy to Railway

1. Push a reviewed branch; `main` auto-deploys.
2. Set `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `IDENTITY_PEPPER`, `CORS_ORIGIN`.
3. Optional: `GEOIP_CSV` or `data/geo-country.csv` for country, `RESEND_API_KEY` for email, lead webhook/Telegram vars, ZeroBuild vars.
4. Redis snapshotting is aggressive under a busy stream. At higher volume, lengthen `save` or rely on AOF.

## Geography

Country comes from edge headers when present. On Railway those headers are empty, so Pulse reads an offline DB-IP Country Lite table and never stores the visitor IP. Attribute DB-IP if you ship their data: https://db-ip.com

## History repair

```bash
npx tsx scripts/repair-history.ts          # preview
npx tsx scripts/repair-history.ts --apply  # writes, after pg_dump
```

## Tracker Script

```html
<script src="https://your-domain.com/t.js" data-id="your_snippet_id"></script>
```

Optional: `data-identity="persistent"`, `data-track-query="true"`, `data-capture-text="true"`.

## API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/auth/register | No | Create account |
| POST | /api/auth/login | No | Sign in |
| POST | /api/auth/forgot | No | Request a password reset |
| POST | /api/auth/reset | No | Set a new password |
| POST | /api/auth/refresh | No | Refresh token |
| POST | /api/collect | No | Receive events (tracker) |
| GET | /api/projects | Yes | List projects |
| GET | /api/analytics/:id/overview | Yes | Overview stats |
| GET | /api/admin/health | Admin | Pipeline lag and data-quality flags |

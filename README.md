# InsightDesk (Review Analysis)

Web app for collecting reviews and generating simple analytics per project (count, average rating, distribution). Includes client/project management, prompt templates, and optional AI summaries.

## Features

- Auth (Supabase)
- Clients + projects
- Manual review entry + analytics (`/projects/[projectId]/reviews`)
- Insights generator (`/api/insights/generate`) + prompt templates
- Optional AI pros/cons summary across a client's reviews (`OPENAI_API_KEY`)
- Optional public share links with token + expiry (`/share/[token]`)

## Setup

### 1) Supabase database

1. Create a Supabase project
2. Open Supabase SQL Editor and run: `supabase/schema.sql`

### 2) Environment variables

Create `.env.local`:

```bash
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=... # required for /share/[token] (server-only secret)
OPENAI_API_KEY=...            # optional (enables AI summaries)
```

### 3) Run the app

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Checklists

- Smoke test: `docs/smoke-test.md`
- Deployment: `docs/deployment.md`

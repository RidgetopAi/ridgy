# Ridgy

Ridgy personal assistant — modular monolith (Fastify + Postgres/pgvector + `@ridgy/memory` + mobile-first React/Vite/Tailwind PWA).

## Workspaces

- `packages/memory` (`@ridgy/memory`): Episodic extraction, wall-clock salience/decay, entity graph, Passive Briefing, AutoSleep consolidation, and native memory tools.
- `packages/shared` (`@ridgy/shared`): Shared TypeScript contracts across all slices.
- `apps/server` (`@ridgy/server`): Fastify modular monolith:
  - **Slice 1 (Core Spine):** `auth`, `chat` (multi-thread MRP SSE streaming, Hydrogen → Neon escalation, cache-friendly batched compaction, inline Markdown Report Views), `memory` adapter, `voice` (Gemini Audio STT).
  - **Slice 2 (Action & Research):** Live `web_search` (Gemini Google Search grounding), `todos` & scheduled reminders + Web Push (VAPID, Apple APNs + Google FCM).
  - **Slice 3 (Google Workspace & Settings):** `settings` control center (`gmailSendEnabled` draft-only default), multi-account `google` OAuth2 (AES-256-GCM encrypted tokens) for Calendar + Gmail.
  - **Slice 4 (Docs & Mandrel Bridge):** `docs` (PDF/CSV/Markdown/text upload + hybrid pgvector/FTS search) and `mandrel` (HTTP/MCP bridge to Mandrel engineering memory).
- `apps/web` (`@ridgy/web`): Mobile-first React + Vite + Tailwind PWA (Linux & iPhone) with multi-thread MRP feed, inline Reports + isolated multi-page PDF export, Voice recorder, Todos & Web Push, Docs library, and Settings & Connections control center.

## Quickstart

```bash
cp .env.example .env
# Set GEMINI_API_KEY (and optional SUBQ_API_KEY, VAPID_*, GOOGLE_*, MANDREL_*) in .env

npm install
npm run build
npm run migrate

# Terminal 1: Fastify API server (http://localhost:3400, also serves built PWA)
npm run dev:server

# Terminal 2: Vite PWA dev server (http://localhost:5173)
npm run dev:web
```

## Verification

```bash
npm run typecheck
npm run build
npm test          # runs @ridgy/memory (9 tests) + @ridgy/server (8 tests)
```

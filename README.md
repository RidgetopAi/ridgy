# Ridgy

Ridgy personal assistant — modular monolith (Fastify + Postgres/pgvector + `@ridgy/memory` + mobile-first React/Vite/Tailwind PWA).

## Workspaces

- `packages/memory` (`@ridgy/memory`): Episodic extraction, wall-clock salience/decay, entity graph, Passive Briefing, AutoSleep consolidation, and native memory tools.
- `packages/shared` (`@ridgy/shared`): Shared TypeScript contracts (`Thread`, `Mrp`, `InlineReport`, `ChatStreamEvent`, auth/voice DTOs).
- `apps/server` (`@ridgy/server`): Fastify modular monolith (`auth`, `chat`, `memory`, `voice`) with SSE streaming, inline Markdown Report Views, Hydrogen → Neon escalation, and cache-friendly batched thread compaction.
- `apps/web` (`@ridgy/web`): Mobile-first React + Vite + Tailwind PWA (Linux & iPhone) with multi-thread switcher, saveable MRP feed, inline Report View cards/fullscreen reader, Gemini Audio voice recorder, and Neon escalation toggle.

## Quickstart

```bash
cp .env.example .env
# Set GEMINI_API_KEY (and optionally DATABASE_URL / SUBQ_API_KEY) in .env

npm install
npm run build
npm run migrate

# Terminal 1: Fastify API server (http://localhost:3400)
npm run dev:server

# Terminal 2: Vite PWA dev server (http://localhost:5173)
npm run dev:web
```

## Verification

```bash
npm run typecheck
npm run build
npm test          # runs @ridgy/memory (9 tests) + @ridgy/server (3 tests)
```

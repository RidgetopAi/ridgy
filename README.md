# Ridgy

Personal AI assistant built as a **modular monolith** (Fastify + Postgres/pgvector + `@ridgy/memory` + mobile-first React/Vite PWA).

## Workspace Layout

- `packages/memory` (`@ridgy/memory`) — Isolated memory engine (AutoSleep Savant consolidation, Passive Briefing, `recall_memory` entity graph, Postgres + `pgvector`).
- `packages/shared` (`@ridgy/shared`) — Shared TypeScript domain contracts (`Thread`, `MRP`, `Report`, stream events).
- `apps/server` (`@ridgy/server`) — Fastify modular monolith backend. Each domain under `src/modules/` owns its migrations, service, routes, and agent tools.
- `apps/web` (`@ridgy/web`) — Mobile-first PWA (Linux + iPhone) with TanStack Query + minimal Zustand UI state.

## Slice 1 Scope

1. Core Spine: Multi-thread chat, first-class **MRP (Message-Response Pair)** blocks with save/pin, inline Markdown **Report View**, `@ridgy/memory` integration, auth foundation, mobile-first PWA shell.
2. Voice / STT via browser `MediaRecorder` → Fastify → Gemini audio.
3. Long-thread rolling compaction (decoupled from `@ridgy/memory` AutoSleep).

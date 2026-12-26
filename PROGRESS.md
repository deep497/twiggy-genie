# Twiggy Genie — Progress (`PROGRESS.md`)

## Current Phase: Phase 1 Complete (Ready for Phase 2)

### Done (Phase 1)
- [x] Saved full brief and working rules to `AGENTS.md`.
- [x] Inspected all files in `data/twiggy_genie_v1/` and documented findings + ETA formula in `DATA_NOTES.md`.
- [x] Recorded architectural & product decisions in `DECISIONS.md`.
- [x] Generated `JWT_SECRET` in `.env` and created `.env.example` (variable names only).
- [x] Configured strict TypeScript (`tsconfig.json`), ESM `package.json`, and Vitest (`vitest.config.ts`).
- [x] Created Postgres migrations (`src/db/migrations/001_init.sql`), migration runner (`src/db/migrate.ts`), and idempotent seed script (`src/db/seed.ts`) with all 120 restaurants and 3,000 dishes.
- [x] Implemented `src/domain/`: `cities.ts`, `eta.ts`, `safety.ts` (fail-closed, allergen synonym normalization, eggetarian/veg/jain/nonveg rules), `lifecycle.ts` (timestamp-driven status & cancellation rules), `auth.ts`, `commerce.ts`, `errors.ts`.
- [x] Implemented Express API (`src/app.ts`, `src/server.ts`, `src/api/authRoutes.ts`, `src/api/commerceRoutes.ts`) including `/api/health`, `/api/auth/signup`, `/api/auth/login`, `/api/profile`, rate-limited `/api/eval/token`, restaurant search, menus, single-restaurant carts, order previews/confirmations, orders, and cancellation.
- [x] Executed migrations and seed on Neon Postgres, verified server startup, and passed all 18 unit & integration tests (`tests/domain.test.ts`, `tests/api.integration.test.ts`).

### Pending (Upcoming Phases)
- [ ] Phase 2: Remote MCP server (`/mcp`, Streamable HTTP, per-user bearer auth, all 8 MCP tools with typed schemas).
- [ ] Phase 3: Genie AI agent (`src/agent/` using Gemini + same MCP tools, prompt-injection defense, clarifying questions, Rs 2,000 guardrail, multi-turn edits) + React (Vite) web app (`web/`).
- [ ] Phase 4: Evals (`scripts/eval.ts` on 25+ intents with metrics in `README.md`), `ARCHITECTURE.md`, bonus features, deployment verification.

### Known Issues
- None.

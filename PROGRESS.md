# Twiggy Genie — Progress (`PROGRESS.md`)

## Current Phase: Phase 2 Complete (Ready for Phase 3)

### Done (Phase 1)
- [x] Saved full brief and working rules to `AGENTS.md`.
- [x] Inspected all files in `data/twiggy_genie_v1/` and documented findings + ETA formula in `DATA_NOTES.md`.
- [x] Recorded architectural & product decisions in `DECISIONS.md`.
- [x] Generated `JWT_SECRET` in `.env` and created `.env.example` (variable names only).
- [x] Configured strict TypeScript (`tsconfig.json`), ESM `package.json`, and Vitest (`vitest.config.ts`).
- [x] Created Postgres migrations (`src/db/migrations/001_init.sql`), migration runner (`src/db/migrate.ts`), and idempotent seed script (`src/db/seed.ts`) with all 120 restaurants and 3,000 dishes.
- [x] Implemented `src/domain/`: `cities.ts`, `eta.ts`, `safety.ts`, `lifecycle.ts`, `auth.ts`, `commerce.ts`, `errors.ts`.
- [x] Implemented Express API (`src/app.ts`, `src/server.ts`, `src/api/authRoutes.ts`, `src/api/commerceRoutes.ts`).

### Done (Phase 2)
- [x] Added untrusted catalog sanitizer (`src/domain/sanitize.ts`) stripping prompt-injection directives from restaurant/dish text.
- [x] Hardened confirmations in `src/domain/commerce.ts`: 5-minute TTL, bound to user + cart + live prices + address/coords, `SELECT ... FOR UPDATE` atomic single-use, `quantity: 0` cart removal/swap, and budget warnings.
- [x] Implemented Streamable HTTP MCP server at `/mcp` (`src/mcp/httpHandler.ts`, `src/mcp/tools.ts`) with per-user Bearer auth, session-owner enforcement, structured `{ code, message, next_step }` errors, and all 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) plus MCP elicitation for orders > Rs 2,000.
- [x] Added adversarial MCP tests (`tests/mcp.adversarial.test.ts`) covering forged/expired/reused/other-user confirmations, concurrent double `place_order`, cart/profile/address mutations after preview, guessed IDs, all 8 injected descriptions, allergen/diet/budget traps, and elicitation.
- [x] Verified all 8 tools end-to-end against live server using `@modelcontextprotocol/inspector --cli` with an `/api/eval/token` token.
- [x] Documented client setup in `MCP.md` and trust boundaries in `ARCHITECTURE.md`.

### Pending (Upcoming Phases)
- [ ] Phase 3: Genie AI agent (`src/agent/` using Gemini + same MCP tools, prompt-injection defense, clarifying questions, Rs 2,000 guardrail, multi-turn edits) + React (Vite) web app (`web/`).
- [ ] Phase 4: Evals (`scripts/eval.ts` on 25+ intents with metrics in `README.md`), bonus features, deployment verification.

### Known Issues
- None.

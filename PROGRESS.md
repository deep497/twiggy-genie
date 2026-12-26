# Twiggy Genie — Progress (`PROGRESS.md`)

## Current Phase: Phase 4 Complete (All Phases Complete)

### Done (Phase 1 & 2)
- [x] Dataset analysis (`DATA_NOTES.md`), Postgres schema (`001_init.sql`), seed (120 restaurants, 3,000 dishes), auth + rate-limited `/api/eval/token`.
- [x] Fail-closed safety module (`src/domain/safety.ts`), Haversine ETA (`src/domain/eta.ts`), timestamp-driven lifecycle (`src/domain/lifecycle.ts`), Commerce API.
- [x] Remote Streamable HTTP MCP server at `/mcp` (`src/mcp/httpHandler.ts`, `src/mcp/tools.ts`) with all 8 tools, 5-min single-use confirmations, MCP elicitation, `MCP.md`, `ARCHITECTURE.md`, and Inspector CLI verification.

### Done (Phase 3)
- [x] Selected and verified `gemini-3.1-flash-lite` (`GEMINI_MODEL` in `.env`).
- [x] Built Genie agent (`src/agent/genieAgent.ts`) via `/mcp` with code-level order confirmation gate (`src/agent/orderGate.ts`) and monotonic chat guardrails (`src/agent/guardrails.ts`).
- [x] Added `002_chat_sessions.sql`, streaming chat (`/api/chat/stream`), SSE order tracker (`/api/orders/:id/stream`), simulator advance, safety-checked usuals (`/api/recommendations`), and React Vite UI (`web/`).
- [x] Ran 26-intent evals (`npm run eval -- --limit 26`): 26/26 passed (100.0%), 0 constraint violations.

### Done (Phase 4)
- [x] Bonuses: Web Speech API voice buttons hidden when unsupported, Hinglish understanding & replies, Group Orders (`003_group_orders.sql`, `src/domain/groupOrder.ts`, `src/api/groupRoutes.ts`, `GroupOrderPanel.tsx`) with per-owner safety + cross-group allergen conflict warnings + host-only checkout, and time-of-day + Open-Meteo weather suggestions (`src/domain/weather.ts`).
- [x] Deployment prep: `GET /health`, `PORT` from env, `render.yaml`, `DEPLOY.md`, verified production build & start locally.
- [x] Documentation & Audit: Updated `README.md`, `ARCHITECTURE.md`, created `WALKTHROUGH.md` and `AUDIT.md`.
- [x] Final verification: Added `tests/phase4.test.ts`, verified all tests pass, scanned git history for zero secrets, verified fresh-clone build, and pushed to `origin main`.

### Known Issues
- None.

# Twiggy Genie — Progress (`PROGRESS.md`)

## Current Phase: Phase 3 Complete

### Done (Phase 1 & 2)
- [x] Dataset analysis (`DATA_NOTES.md`), Postgres schema (`001_init.sql`), seed (120 restaurants, 3,000 dishes), auth + rate-limited `/api/eval/token`.
- [x] Fail-closed safety module (`src/domain/safety.ts`), Haversine ETA (`src/domain/eta.ts`), timestamp-driven lifecycle (`src/domain/lifecycle.ts`), Commerce API.
- [x] Remote Streamable HTTP MCP server at `/mcp` (`src/mcp/httpHandler.ts`, `src/mcp/tools.ts`) with all 8 tools, 5-min single-use confirmations, MCP elicitation, `MCP.md`, `ARCHITECTURE.md`, and Inspector CLI verification.

### Done (Phase 3)
- [x] Discovered available Gemini models and verified `gemini-3.1-flash-lite` with tool calling & streaming; saved `GEMINI_MODEL=gemini-3.1-flash-lite` in `.env`.
- [x] Built `src/agent/genieAgent.ts` as an MCP client of `/mcp` (no direct DB access) with `src/agent/orderGate.ts` (code-level English/Hinglish explicit-yes gate + 2-step gate > Rs 2,000), `src/agent/guardrails.ts` (chat can only tighten safety), `MAX_TOOL_STEPS = 8`, compact tool payloads, 25s LLM timeouts, and fast rate-limit/quota handling.
- [x] Added migration `002_chat_sessions.sql`, streaming chat endpoint (`POST /api/chat/stream`), live SSE order tracker (`GET /api/orders/:id/stream`), simulator stage advance (`POST /api/orders/:id/advance`), and safety-filtered `"Your usual from X?"` (`GET /api/recommendations`).
- [x] Built React + Vite web app in `web/` (signup/login, profile editor, streaming chat with tool trace, preview card with confirm button, live cart panel, SSE order tracker, order history, voice in/out, and usuals chips) served by Express from `web/dist`.
- [x] Built `scripts/eval.ts` (`npm run eval`) with `--limit`, `--ids`, `--retry-failed`, `--reset`, and incremental save/resume; ran 26 intents (26/26 passed, 0 constraint violations) and recorded metrics + root-cause fix in `README.md`.
- [x] Verified full browser flow on `http://localhost:3095` from signup and chat ordering through `DELIVERED` and `"Your usual"` chip appearance.

### Known Issues
- None.

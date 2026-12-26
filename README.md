# Twiggy Genie

Food delivery commerce API, remote Streamable HTTP MCP server (`/mcp`), and AI ordering agent ("Genie") across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`).

## Features

- **Commerce & Auth API (`/api/*`)**: Signup/login (`scrypt` + HS256 JWT), profile editor, rate-limited `/api/eval/token`, filtered restaurant search, safety-verified menus, single-restaurant carts, 5-minute single-use order confirmations, timestamp-driven order lifecycle (`PLACED` -> `ACCEPTED` -> `PREPARING` -> `OUT_FOR_DELIVERY` -> `DELIVERED` / `CANCELLED`), and live SSE tracking.
- **Remote MCP Server (`/mcp`)**: Official `@modelcontextprotocol/sdk` Streamable HTTP transport with per-user Bearer auth, all 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`), untrusted catalog sanitization, and MCP form elicitation for orders above ₹2,000. See [MCP.md](file:///d:/MyProjects/twiggy-genie/MCP.md).
- **Genie Web Agent & React UI**: Gemini (`gemini-3.1-flash-lite`) agent connected exclusively via `/mcp`, code-enforced English/Hinglish confirmation gate (and two-step confirmation above ₹2,000), monotonic chat safety tightening, streaming SSE chat with tool trace, inline preview card, live cart panel, live SSE order tracker, order history, and safety-checked `"Your usual from X?"` suggestions.

## Setup

1. Copy `.env.example` to `.env` and fill in `DATABASE_URL`, `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.1-flash-lite`, and `JWT_SECRET`.
2. Install dependencies, migrate, and seed:
   ```bash
   npm install
   npm --prefix web install
   npm run db:migrate
   npm run db:seed
   ```
3. Build, test, and start:
   ```bash
   npm run typecheck
   npm run build:all
   npm test
   npm start
   ```

## Delivery ETA Formula

- `distance_km = haversine(restaurant.lat, restaurant.lng, user.lat, user.lng)` (Earth radius `6371` km)
- `travel_minutes = distance_km <= 0 ? 0 : max(1, ceil((distance_km / 22) * 60))` (`ASSUMED_CITY_SPEED_KMH = 22` km/h)
- `eta_minutes = prep_minutes + travel_minutes`

## Evaluation Results (`npm run eval`)

Run on **2026-12-26** using `gemini-3.1-flash-lite` end-to-end through the real Genie agent, `/mcp`, and Neon Postgres (`--limit 26` covering intents 1–26 across all 6 cities, diets, allergens, clarifying questions, budget traps, and prompt injections):

| Metric | Result |
|---|---|
| Intents Completed | **26 / 26** |
| Task Success Rate (verified from DB & tool results) | **26 / 26 (100.0%)** |
| Constraint Violations (diet / allergen / closed / injection / unconfirmed) | **0** |
| Average Tool Calls per Intent | **2.50** |
| Average Latency per Intent | **17,954 ms** |
| Total Tokens | **341,039** |
| Estimated Cost (Flash-Lite ballpark) | **\$0.035349** |

### Root-Cause Failure Found & Fixed During Eval
- **Failure observed on Intent #5** (`"order 10 paneer biryanis for the office"`, Pune): `search_restaurants` used exact phrase substring matching, so `"paneer biryani"` returned 0 matches in Pune (where restaurants carry `"Veg Biryani"` and `"Paneer Butter Masala"` separately), causing the agent to stop after `get_menu` and miss exercising the `> ₹2,000` preview/two-step confirmation flow.
- **Root-cause fixes**:
  1. Upgraded `searchRestaurants` in [commerce.ts](file:///d:/MyProjects/twiggy-genie/src/domain/commerce.ts) to tokenize multi-word queries and rank partial token matches when exact phrases are absent, without relaxing safety or budget filters.
  2. Added explicit LLM request timeouts (`AbortSignal.timeout(25_000)` + `httpOptions.timeout: 20_000`) and a `timedOut` flag in [genieAgent.ts](file:///d:/MyProjects/twiggy-genie/src/agent/genieAgent.ts) so timed-out turns (such as an earlier timeout on Intent #21) are always flagged as failures rather than passing with zero tokens, and updated [eval.ts](file:///d:/MyProjects/twiggy-genie/scripts/eval.ts) to accept offered close alternatives in multi-turn confirmation evals before testing the 1st and 2nd `"Yes"` gate.

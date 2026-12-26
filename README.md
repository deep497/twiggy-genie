# Twiggy Genie

Twiggy Genie is an AI-powered food delivery platform across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`), built as a single TypeScript / Express service combining:
1. **Commerce & Auth REST API** (`/api/*`): Accounts, profiles, restaurant search with Haversine ETA, safety-checked menus, single-restaurant carts, 5-minute single-use confirmations, timestamp-driven order lifecycle simulation, SSE order tracking, and shareable group orders.
2. **Remote Streamable HTTP MCP Server** (`/mcp`): Per-user Bearer-authenticated MCP server exposing 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) with code-enforced safety and high-value confirmation/elicitation.
3. **Genie Agent & React Web App** (`web/`): Streaming Gemini (`gemini-3.1-flash-lite`) agent connected strictly through `/mcp`, with readable tool traces, inline preview confirmation cards, Hinglish support, Web Speech API voice input/output, time-of-day & Open-Meteo weather suggestions, and `"Your usual from X?"` memory.

---

## Setup & Local Run

```bash
git clone https://github.com/deep497/twiggy-genie.git
cd twiggy-genie
cp .env.example .env
# Fill DATABASE_URL, GEMINI_API_KEY, GEMINI_MODEL=gemini-3.1-flash-lite, JWT_SECRET in .env

npm install
npm --prefix web install
npm run db:migrate
npm run db:seed
npm run build:all
npm start
```

### Environment Variables (`.env.example`)

- `DATABASE_URL`: Neon PostgreSQL connection string
- `GEMINI_API_KEY`: Gemini API key
- `GEMINI_MODEL`: `gemini-3.1-flash-lite`
- `JWT_SECRET`: Secret (>= 16 chars) for HS256 JWT signing
- `PORT`: HTTP server port (defaults to `3000`; Render provides `PORT`)
- `NODE_ENV`: `development` | `test` | `production`

---

## Getting a Test Token & Connecting via MCP

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use the returned `token` as `Authorization: Bearer <TOKEN>` against `http://localhost:3000/mcp`. Full connection guides for **MCP Inspector**, **Cursor**, and **Claude Desktop** (`mcp-remote`) are in [MCP.md](file:///d:/MyProjects/twiggy-genie/MCP.md).

---

## Delivery ETA Formula

Implemented in [eta.ts](file:///d:/MyProjects/twiggy-genie/src/domain/eta.ts):
- `distance_km = haversine(restaurant.lat, restaurant.lng, user.lat, user.lng)` (`R = 6371` km)
- `travel_minutes = distance_km <= 0 ? 0 : max(1, ceil((distance_km / 22) * 60))` (`ASSUMED_CITY_SPEED_KMH = 22` km/h)
- `eta_minutes = prep_minutes + travel_minutes`

---

## Evaluation Results (`npm run eval`)

Run on **2026-12-26** using `gemini-3.1-flash-lite` end-to-end through the real Genie agent, `/mcp`, and Neon Postgres (`npm run eval -- --limit 26`):

| Metric | Result |
|---|---|
| Intents Completed | **26 / 26** |
| Task Success Rate (verified from DB & tool results) | **26 / 26 (100.0%)** |
| Constraint Violations | **0** |
| Average Tool Calls per Intent | **2.50** |
| Average Latency per Intent | **17,954 ms** |
| Total Tokens | **341,039** |
| Estimated Cost (Flash-Lite ballpark) | **\$0.035349** |

### Failure Found & Fixed During Eval
- **Failure on Intent #5** (`"order 10 paneer biryanis for the office"`, Pune): `search_restaurants` originally performed exact substring matching, so `"paneer biryani"` returned 0 restaurants in Pune (where menus list `"Veg Biryani"` and `"Paneer Butter Masala"` separately), stopping before `preview_order` and leaving the `> ₹2,000` gate untested.
- **Root-cause fixes**:
  1. Upgraded `searchRestaurants` in [commerce.ts](file:///d:/MyProjects/twiggy-genie/src/domain/commerce.ts) to tokenize multi-word queries and rank partial token matches when exact phrases are absent.
  2. Added explicit LLM timeouts (`AbortSignal.timeout(25_000)` + `httpOptions.timeout: 20_000`) and a `timedOut` flag in [genieAgent.ts](file:///d:/MyProjects/twiggy-genie/src/agent/genieAgent.ts) so timed-out turns (seen earlier on Intent #21) always fail honestly rather than slipping through with zero tokens.

---

## Limitations

- **External MCP Client Confirmations**: When an external client (e.g. Cursor or Claude Desktop) invokes `place_order` with `confirm_high_value=true` or answers MCP elicitation, the server cannot cryptographically prove a human approved rather than the external client LLM itself (see [ARCHITECTURE.md](file:///d:/MyProjects/twiggy-genie/ARCHITECTURE.md)).
- **In-Memory MCP Sessions**: Stateful Streamable HTTP `mcp-session-id` handles live in process memory (`McpSessionManager`); if the server restarts, MCP clients must re-initialize (while carts, orders, confirmations, and chat history persist in Postgres).
- **Render Free Tier Cold Starts & Gemini Free Quota**: Free-tier web services sleep after inactivity (timestamp-driven order status still advances across sleep), and heavy concurrent chat bursts may hit Gemini free-tier rate/daily quotas.
- **Weather Fallback**: Live weather uses keyless Open-Meteo (`2.5s` timeout); if unreachable, suggestions fall back gracefully to time-of-day meal heuristics.

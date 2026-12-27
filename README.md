# Twiggy Genie

Twiggy Genie is an AI-powered food delivery platform across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`), served from a single TypeScript / Express 5 deployment combining:

1. **Commerce & Auth REST API (`/api/*`)**: Accounts, dietary/allergen profiles, Haversine ETA restaurant search, safety-filtered menus, single-restaurant carts, 5-minute single-use confirmations, timestamp-driven order lifecycle simulation, SSE order tracking, and shareable group orders.
2. **Remote Streamable HTTP MCP Server (`/mcp`)**: Official `@modelcontextprotocol/sdk` server with per-user Bearer JWT authentication and 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
3. **Genie Web Agent & React App (`web/`)**: Streaming Gemini (`gemini-3.1-flash-lite`) agent connected strictly through `/mcp` (never bypassing MCP to touch Postgres), with code-enforced English/Hinglish confirmation gates, readable tool traces, inline order previews, live cart, SSE tracking, Web Speech voice I/O, weather/time-of-day picks, and `"Your usual from X?"` memory.

- **Live URL**: [https://twiggy-genie-jqr6.onrender.com](https://twiggy-genie-jqr6.onrender.com)
- **Repository**: [github.com/deep497/twiggy-genie](https://github.com/deep497/twiggy-genie)

---

## Setup & Run Locally

```bash
git clone https://github.com/deep497/twiggy-genie.git
cd twiggy-genie
cp .env.example .env
# Edit .env and fill DATABASE_URL, GEMINI_API_KEY, GEMINI_MODEL=gemini-3.1-flash-lite, JWT_SECRET

npm install
npm --prefix web install
npm run db:migrate
npm run db:seed
npm run build:all
npm start
```

Server runs on `http://localhost:3000` (or `process.env.PORT`). Health check: `GET /health` and `GET /api/health`.

### Environment Variables ([.env.example](.env.example))

| Name | Purpose |
|---|---|
| `DATABASE_URL` | Neon PostgreSQL connection string (`postgresql://...?sslmode=require`) |
| `GEMINI_API_KEY` | Google AI Studio Gemini API key |
| `GEMINI_MODEL` | Gemini Flash-Lite model ID (`gemini-3.1-flash-lite`) |
| `JWT_SECRET` | HS256 JWT signing secret (>= 16 chars) |
| `PORT` | HTTP listening port (defaults to `3000`; Render sets automatically) |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PUBLIC_URL` | Public deployment URL used in documentation and links |

---

## Demo Test Logins

Seeded idempotently by [seed.ts](src/db/seed.ts):

| Email | Password | City | Diet | Blocked Allergens | Default Budget |
|---|---|---|---|---|---|
| `asha.veg@twiggy.demo` | `DemoPass123!` | Bengaluru | `veg` | `peanut` | Rs 500 |
| `rohan.nonveg@twiggy.demo` | `DemoPass123!` | Mumbai | `nonveg` | none | Rs 800 |
| `meera.jain@twiggy.demo` | `DemoPass123!` | Delhi | `jain` | `dairy` | Rs 600 |

---

## Getting a Bearer Token (`/api/eval/token`)

Create a fresh user with any profile and receive a JWT usable on both `/api/*` and `/mcp`:

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:
```json
{
  "token": "<JWT>",
  "userId": "...",
  "profile": { ... }
}
```

---

## Connecting an MCP Client (`/mcp`)

The `/mcp` endpoint uses **Streamable HTTP** and extracts the user strictly from `Authorization: Bearer <TOKEN>`.

### MCP Inspector (CLI)

```bash
# List and strictly validate all 8 tool schemas
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp \
  --transport http \
  --header "Authorization: Bearer <TOKEN>" \
  --method tools/list --strict

# Call a tool
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp \
  --transport http \
  --header "Authorization: Bearer <TOKEN>" \
  --method tools/call \
  --tool-name search_restaurants \
  --tool-args-json '{"veg":true,"max_price":350}'
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json` via `mcp-remote`)

Claude Desktop uses stdio servers, so bridge to `/mcp` with `mcp-remote` and `--no-oauth` (so 401 never triggers browser OAuth discovery):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3000/mcp",
        "--header",
        "Authorization:Bearer <TOKEN>",
        "--no-oauth"
      ]
    }
  }
}
```

*(For non-loopback `http://` servers in a private network, append `--allow-http`. Over `https://`, `--allow-http` is not needed.)*

---

## Feature Status

| Feature | Status | Notes |
|---|---|---|
| M1: Auth, profiles, city coordinate resolution, user isolation | Working | `scrypt` + HS256 JWT; 6 city centroids from dataset |
| M2: Search filters, Haversine ETA, menus, single-rest cart, lifecycle, closed blocks | Working | `eta_minutes = prep_minutes + ceil((haversine_km / 22) * 60)` |
| M3: Remote MCP `/mcp` (Streamable HTTP, 8 typed tools, 5-min single-use confirmation) | Working | Verified via `@modelcontextprotocol/sdk` tests & Inspector CLI |
| M4: NL ordering, multi-turn edits, 1 clarifying question, preview + yes gate | Working | English default; code-enforced gate in [orderGate.ts](src/agent/orderGate.ts) |
| M5: Code guardrails (allergens + synonyms, diet, > Rs 2,000, prompt injections) | Working | Fail-closed [safety.ts](src/domain/safety.ts) + [sanitize.ts](src/domain/sanitize.ts) |
| M6: End-to-end eval script (`>= 25` intents) | Working | 26 intents evaluated in [eval-results.json](eval-results.json) |
| Streaming chat + readable tool trace | Working | SSE `/api/chat/stream` + collapsible tool trace in UI |
| Preference memory (`"Your usual from X?"`) | Working | Safety-checked against current profile & restaurant `is_open` |
| Live order tracking via SSE | Working | `/api/orders/:id/stream` + simulator stage advance |
| Web Speech API voice in/out | Working | Uses `en-IN` for English; buttons hidden when browser lacks support |
| Hinglish understanding & replies | Working | Defaults to English; replies in Hinglish/Hindi only when user does |
| Group orders by shared link | Working | Per-owner dish safety, cross-group allergen conflict alerts, host-only checkout |
| Time-of-day & weather suggestions | Working | Keyless Open-Meteo (`2.5s` timeout) with time-of-day fallback |

---

## Evaluation Results (`npm run eval`)

Evaluated on **2026-12-26** with **`gemini-3.1-flash-lite`** across **26 intents** (`--limit 26`, IDs 1–26 in [intents.json](data/twiggy_genie_v1/intents.json)) end-to-end through the real Genie agent, `/mcp`, and Neon Postgres ([eval-results.json](eval-results.json)):

| Metric | Value |
|---|---|
| Intents Completed | **26 / 26** |
| Task Success Rate (verified from DB & tool outputs) | **26 / 26 (100.0%)** |
| Constraint Violations (diet / allergen / closed / injection / unconfirmed) | **0** |
| Average Tool Calls per Intent | **2.50** |
| Average Latency per Intent | **17,954 ms** |
| Total Tokens | **341,039** |
| Estimated Cost (Flash-Lite ballpark) | **\$0.035349** |

### Root-Cause Failure Found & Fixed
- **Failure on Intent #5** (`"order 10 paneer biryanis for the office"`, Pune): `searchRestaurants` originally used exact substring matching, so `"paneer biryani"` matched 0 dishes in Pune (where menus list `"Veg Biryani"` and `"Paneer Butter Masala"` separately), causing the agent to stop before `preview_order` and leaving the `> Rs 2,000` confirmation flow untested.
- **Root-cause fix**: Updated `searchRestaurants` in [commerce.ts](src/domain/commerce.ts) to tokenize multi-word queries and rank partial token matches when exact phrases are absent, and added explicit LLM request timeouts (`AbortSignal.timeout(25_000)` + `httpOptions.timeout: 20_000`) plus a `timedOut` flag in [genieAgent.ts](src/agent/genieAgent.ts) so timed-out turns always fail honestly rather than reporting pass with zero tokens.

---

## Limitations

- **External MCP Client Confirmations**: When an external client (Cursor, Claude Desktop) answers MCP elicitation or passes `confirm_high_value=true` above ₹2,000, the server cannot cryptographically prove a human approved rather than the external client LLM itself (see [ARCHITECTURE.md](ARCHITECTURE.md)).
- **In-Memory MCP Sessions**: Streamable HTTP `mcp-session-id` objects live in memory; if the server restarts, external MCP clients must re-initialize (while carts, confirmations, orders, and chat history persist in Postgres).
- **Free-Tier Quotas & Cold Starts**: Heavy bursts can hit Gemini free-tier rate/daily limits (the UI and eval runner catch 429s cleanly without crashing). The Render free service sleeps when idle, so the first request after an idle period can take about a minute.
- **Weather Fallback**: Keyless Open-Meteo is bounded to a 2.5s timeout and falls back to time-of-day heuristics if offline.

---

## AI Usage Log

- **Planning & Prompts**: **Claude** was used for initial phase planning and prompt drafting.
- **Implementation, Tests & Deployment**: **Antigravity (powered by Gemini Hydrogen)** authored all application code, database migrations, MCP server handlers, Genie agent & guardrails, React frontend, unit/integration/adversarial tests, evaluation runner, documentation, and Render deployment configuration, and executed all local and live verification checks.

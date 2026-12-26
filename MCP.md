# Twiggy Genie — Remote MCP Server Guide (`MCP.md`)

Twiggy Genie exposes a remote **Streamable HTTP** MCP server at `/mcp` (e.g. `http://localhost:3000/mcp`) with per-user Bearer JWT authentication.

The authenticated user is always derived from the `Authorization: Bearer <token>` header—never from a tool argument.

---

## 1. Obtaining a Bearer Token

Start the server (`npm run build && npm start`), then obtain a token via either:

### Option A: Eval Token Endpoint (Fastest for Testing & Evals)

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

### Option B: Standard Sign Up / Log In

```bash
curl -s -X POST http://localhost:3000/api/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"Password123!","name":"Asha","city":"Bengaluru","diet":"veg","allergens":["peanut"],"defaultBudget":500}'
```

Use the returned `token` as `Authorization: Bearer <TOKEN>`.

---

## 2. Connecting with MCP Inspector

### CLI Mode (Verified)

List and validate all 8 tools + strict JSON schemas:
```bash
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp \
  --transport http \
  --header "Authorization: Bearer <TOKEN>" \
  --method tools/list --strict
```

Call any tool:
```bash
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp \
  --transport http \
  --header "Authorization: Bearer <TOKEN>" \
  --method tools/call \
  --tool-name search_restaurants \
  --tool-args-json '{"veg":true,"max_price":350}'
```

Full ordering flow:
```bash
# 1. Inspect menu (marks safe vs blocked dishes + reasons)
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <TOKEN>" --method tools/call --tool-name get_menu --tool-args-json '{"restaurant_id":"R001"}'

# 2. Add to cart (or quantity=0 to remove)
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <TOKEN>" --method tools/call --tool-name add_to_cart --tool-args-json '{"dish_id":"D0001","quantity":1}'

# 3. View cart
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <TOKEN>" --method tools/call --tool-name view_cart --tool-args-json '{}'

# 4. Preview order (returns 5-minute single-use confirmation_id)
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <TOKEN>" --method tools/call --tool-name preview_order --tool-args-json '{}'

# 5. Place order
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <TOKEN>" --method tools/call --tool-name place_order --tool-args-json '{"confirmation_id":"<CONFIRMATION_ID>"}'

# 6. Track & Cancel
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <TOKEN>" --method tools/call --tool-name track_order --tool-args-json '{"order_id":"<ORDER_ID>"}'
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <TOKEN>" --method tools/call --tool-name cancel_order --tool-args-json '{"order_id":"<ORDER_ID>","reason":"Changed plans"}'
```

### Web UI Mode

```bash
npx @modelcontextprotocol/inspector
```
In the Inspector UI:
- Transport Type: **Streamable HTTP**
- URL: `http://localhost:3000/mcp`
- Authentication -> Custom Headers: `Authorization`: `Bearer <TOKEN>`

---

## 3. Connecting from Cursor

Cursor supports remote Streamable HTTP MCP servers directly in `.cursor/mcp.json` (or `~/.cursor/mcp.json`):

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

If your Cursor version requires a stdio bridge for bearer headers, use `mcp-remote` (`0.19+`) with `--no-oauth`:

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
        "Authorization: Bearer <TOKEN>",
        "--no-oauth"
      ]
    }
  }
}
```

---

## 4. Connecting from Claude Desktop

Claude Desktop configures local stdio servers in `claude_desktop_config.json`:
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

Because `claude_desktop_config.json` expects a stdio command, bridge to `/mcp` using `mcp-remote` with `--no-oauth` (so 401 never triggers browser OAuth discovery) and `--header`:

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

For non-loopback HTTP in trusted private networks, also append `--allow-http` (production deployments over `https://` do not need `--allow-http`). To keep the token out of process arguments, place `Authorization: Bearer <TOKEN>` in a file and pass `--header-file /path/to/headers.txt` instead of `--header`.

---

## 5. Implemented Tools & Safety Guarantees

1. `search_restaurants` — Filter by `query`, `cuisine`, `veg`, `max_price`, `min_rating`, `max_eta`, `spice_level`, `open_now`, `city`. Only surfaces dishes safe for the user's diet/allergens.
2. `get_menu` — Returns every dish marked `safe: true|false` with structured `safety_reasons` for blocked items.
3. `add_to_cart` — Adds safe dishes from open restaurants; `quantity: 0` removes a dish (for swaps); `replace_cart: true` switches restaurants.
4. `view_cart` — Shows items, totals, ETA, and `budget_status`.
5. `preview_order` — Re-verifies safety, open status, live prices, and budget; returns a single-use `confirmation_id` valid for **5 minutes**, bound to user, cart contents, total, and address.
6. `place_order` — Atomically consumes `confirmation_id` in a Postgres transaction (`SELECT ... FOR UPDATE`). Enforces `> Rs 2,000` extra confirmation via MCP elicitation (when supported by the client) or explicit second call with `confirm_high_value: true`.
7. `track_order` — Computes live status (`PLACED` > `ACCEPTED` > `PREPARING` > `OUT_FOR_DELIVERY` > `DELIVERED` / `CANCELLED`) from stored timestamps.
8. `cancel_order` — Cancels only before `OUT_FOR_DELIVERY`.

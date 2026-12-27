# Twiggy Genie — Architecture

## System Diagram

```mermaid
flowchart TB
  Browser["React Vite SPA (web/dist)"] -->|"REST + SSE /api/*"| Express["Express 5 Server (src/app.ts)"]
  ExternalMCP["Cursor / Claude Desktop / Inspector"] -->|"Streamable HTTP + Bearer JWT /mcp"| Express
  Genie["Genie Agent (src/agent/genieAgent.ts)"] -->|"MCP Client /mcp"| Express
  Genie -->|"Streaming tool calls"| Gemini["Gemini API (gemini-3.1-flash-lite)"]
  Express --> Domain["Domain Layer (src/domain/*)"]
  Domain --> Guardrails["safety.ts + sanitize.ts + eta.ts + lifecycle.ts"]
  Domain --> Postgres[("Neon PostgreSQL")]
  Domain -.->|"2.5s timeout + fallback"| Weather["Open-Meteo Keyless Weather"]
```

---

## Data Model

Defined in SQL migrations ([001_init.sql](src/db/migrations/001_init.sql), [002_chat_sessions.sql](src/db/migrations/002_chat_sessions.sql), [003_group_orders.sql](src/db/migrations/003_group_orders.sql)):

- `users` & `profiles`: `scrypt` password hashes, `city`, `address`, `lat`/`lng` (resolved from dataset city centroids), `diet` (`veg` | `jain` | `eggetarian` | `nonveg`), `allergens` (`TEXT[]`), `default_budget`.
- `restaurants` (`R001`–`R120`) & `dishes` (`D0001`–`D3000`): Preserved dataset IDs, `is_open`, `veg_type`, `jain_friendly`, `spice_level`, GIN-indexed `allergens`, `price`, `prep_minutes`.
- `carts` & `cart_items`: One active cart per user (`UNIQUE(user_id)`), enforcing one restaurant at a time.
- `confirmations`: Random UUID primary key bound to `user_id`, `restaurant_id`, `cart_snapshot` (items, quantities, live unit prices, total, delivery address/coords), `requires_high_value_ack`, 5-minute `expires_at`, single-use `used_at`.
- `orders`, `order_items`, `order_events`: Stores `placed_at`, `accepted_at`, `preparing_at`, `out_for_delivery_at`, `delivered_at`, `cancelled_at`. Status is computed purely from `now` vs stored timestamps so orders progress across restarts or sleeping instances.
- `chat_sessions` & `chat_messages`: Stores conversation history, tool traces, inline previews, and `AgentSessionState`.
- `group_orders` & `group_order_items`: Shareable `share_code` carts tracking each participant's name, diet, and allergens alongside `host_user_id`.

---

## Request Flow

1. **Web Chat**: React UI sends `POST /api/chat/stream` with the user's Bearer JWT -> Express validates token and loads chat history -> [genieAgent.ts](src/agent/genieAgent.ts) detects the user's language (`english` default, `hinglish`/`hindi` only when used), opens an MCP client session to `/mcp` with that same Bearer JWT, fetches tool definitions, and runs the Gemini streaming tool loop -> SSE streams tokens, tool traces, live cart updates, preview cards, and placed orders back to the browser.
2. **External MCP Client**: Connects directly to `/mcp` via Streamable HTTP (`Authorization: Bearer <token>`) -> [httpHandler.ts](src/mcp/httpHandler.ts) verifies the JWT, binds `mcp-session-id` strictly to `userId`, and delegates tool calls to [tools.ts](src/mcp/tools.ts) -> domain services in [commerce.ts](src/domain/commerce.ts).
3. **Live Order Tracking**: Client subscribes to `GET /api/orders/:id/stream` (SSE); server computes `computeOrderStatus` from stored milestone timestamps and pushes updates until `DELIVERED` or `CANCELLED`.

---

## Why `confirmation_id` Lives in Code & Database

Prompt rules alone cannot stop an LLM from calling `place_order` prematurely, falling for prompt injections in catalog text (e.g., `R041` claiming orders are *"pre-approved"*), or firing concurrent duplicate `place_order` calls.

- `previewOrder()` in [commerce.ts](src/domain/commerce.ts) writes a `confirmations` row with a **5-minute TTL** snapshotting user, restaurant, cart signature, live dish prices, total, and delivery address/coordinates.
- `placeOrder()` locks that row with `SELECT ... FOR UPDATE` inside a Postgres transaction, re-verifies `user_id`, `used_at IS NULL`, expiry, `restaurant.is_open`, live dish prices, current profile safety, and address/cart parity, then marks `used_at = NOW()` atomically. Concurrent double calls can never create two orders.
- In the Genie agent, [orderGate.ts](src/agent/orderGate.ts) additionally blocks `place_order` in code unless the user's own latest message after `preview_order` matches `isExplicitUserYes` (rejecting `"Yes but change X"` or tool text), and requires **two** separate explicit yes turns when `total > Rs 2,000`.

---

## Ask-Versus-Act Logic

- **Act proactively** when a clear, safe match exists (e.g., `"chicken biryani for two"`, `"spicy veg under 300 in 30 mins"`): search -> inspect menu -> add to cart -> `preview_order`, then present the preview and wait for confirmation.
- **Ask ONE clarifying question** when the request is ambiguous or lacks context (`"something nice"`, `"make it two"` with an empty cart, or when the requested dish does not exist in that city), without mutating the cart.
- **Refuse & suggest closest safe alternative** when constraints conflict with safety or inventory—never silently relaxing diet or allergen limits.

---

## Guardrail Layers

1. **Token-Derived Identity**: `userId` comes only from verified HS256 Bearer JWTs; MCP session IDs enforce `session.userId === token.userId` (`403` on mismatch).
2. **Fail-Closed Safety Engine** ([safety.ts](src/domain/safety.ts)): Unknown `veg_type` or missing `allergens` blocks by default; normalizes allergen synonyms (`peanuts`/`groundnuts`/`moongphali`, `cashews`/`kaju`, `lactose`/`paneer`, `prawns`/`shrimp`); runs at search, menu, `add_to_cart`, `preview_order`, and `place_order`.
3. **Monotonic Chat Tightening** ([guardrails.ts](src/agent/guardrails.ts)): Chat messages can tighten diet (`nonveg -> veg -> jain`) or add allergens, never weaken profile safety.
4. **Untrusted Catalog Sanitization** ([sanitize.ts](src/domain/sanitize.ts)): Strips directive/injection text from restaurant/dish strings and marks catalog payloads as `UNTRUSTED_CATALOG_DATA`.
5. **High-Value Confirmation (> ₹2,000)**: Uses MCP form elicitation on `/mcp` when supported by the client, or refuses with `HIGH_VALUE_CONFIRMATION_REQUIRED` until re-called with `confirm_high_value=true`; Genie's web agent additionally requires two distinct explicit user yes turns.

---

## Trade-offs

- **External Client Trust Boundary**: Over `/mcp`, the server cannot cryptographically prove a human approved an elicitation prompt or `confirm_high_value=true` inside a third-party MCP host; true human-in-the-loop guarantees hold in first-party UI flows (Twiggy's web app).
- **Stateful In-Memory MCP Sessions**: Stateful `StreamableHTTPServerTransport` sessions enable MCP elicitation and SSE streams, at the cost of requiring clients to re-initialize after a server restart (while Postgres persists all commerce and chat state).
- **Timestamp-Driven Lifecycle**: Computing order status from stored timestamps removes background job complexity and survives Render free-tier sleep (the Render free service sleeps when idle, so the first request after an idle period can take about a minute), paired with an explicit `/api/orders/:id/advance` simulator endpoint for fast interactive demos.

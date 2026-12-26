# Twiggy Genie — Architecture (`ARCHITECTURE.md`)

## Overview

Twiggy Genie runs as a single Node.js / Express 5 service serving:
1. **REST Commerce & Auth API** (`/api/*`)
2. **Remote Streamable HTTP MCP Server** (`/mcp`)
3. **Genie Agent & Web App** (Phase 3)

All REST routes and MCP tools share the exact same domain layer (`src/domain/*`) backed by Neon PostgreSQL (`src/db/*`).

---

## Layered Structure

- `src/domain/`:
  - `cities.ts`: Dataset-derived centroids for the 6 cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`).
  - `eta.ts`: `eta_minutes = prep_minutes + ceil((haversine_km / 22) * 60)` (`ASSUMED_CITY_SPEED_KMH = 22`).
  - `safety.ts`: Fail-closed diet (`veg`, `jain`, `eggetarian`, `nonveg`) and allergen evaluator with synonym normalization, returning structured block reasons.
  - `sanitize.ts`: Strips instruction-like prompt-injection payloads from untrusted restaurant/dish catalog text and attaches `UNTRUSTED_CATALOG_DATA` notices.
  - `lifecycle.ts`: Deterministic timestamp-driven order state machine (`PLACED` > `ACCEPTED` > `PREPARING` > `OUT_FOR_DELIVERY` > `DELIVERED` / `CANCELLED`).
  - `auth.ts`: `crypto.scrypt` password hashing, HS256 `jose` JWTs, profile management, and `/api/eval/token` provisioning.
  - `commerce.ts`: Transactional cart, single-use 5-minute order confirmations, and atomic order placement.
- `src/mcp/`:
  - `tools.ts`: Registers the 8 MCP tools with Zod input/output schemas and structured `next_step` errors.
  - `httpHandler.ts`: Per-user authenticated Streamable HTTP transport (`McpSessionManager`), enforcing `session.userId === token.userId` to prevent session hijacking.

---

## Trust Boundaries & High-Value Confirmation Limitation

- **User Identity**: Always extracted from the verified Bearer JWT on `/api/*` and `/mcp`. Tool arguments never accept a `user_id`.
- **Untrusted Catalog Data**: Restaurant names, descriptions, and dish names are treated strictly as untrusted data. Safety checks (`evaluateDishSafety`) operate only on structured columns (`veg_type`, `jain_friendly`, `allergens`), and `sanitizeCatalogText` strips instruction-like directives before returning catalog fields over MCP.
- **External MCP Client Confirmation Limit (> ₹2,000)**:
  - When an order exceeds ₹2,000, the server attempts MCP form elicitation if the connected client advertises `elicitation` capability; otherwise `place_order` refuses with `HIGH_VALUE_CONFIRMATION_REQUIRED` until re-called with `confirm_high_value=true`.
  - **Architectural limitation**: In an external MCP client (such as Cursor, Claude Desktop, or an automated test harness), the server cannot cryptographically prove that a real human—rather than the client LLM itself—approved the `elicitation` prompt or passed `confirm_high_value=true`. Real human-in-the-loop guarantees against rogue tool calls only hold in first-party UI clients (such as Twiggy's own web UI in Phase 3) or human-gated client hosts.

# Twiggy Genie — Architectural & Implementation Decisions (`DECISIONS.md`)

## Phase 1

1. **Authoritative Dataset Format & IDs**:
   - Seed directly from `data/twiggy_genie_v1/restaurants.json` (120 restaurants, `R001`–`R120`) and `dishes.json` (3,000 dishes, `D0001`–`D3000`). IDs are preserved verbatim because automated evals and hidden tests reference them directly.
2. **Closed Restaurants (`is_open`)**:
   - `restaurants.is_open` is the authoritative flag for open/closed status (matching `data/twiggy_genie_v1/README.md`: "Restaurants with `is_open: false` must not take orders"). `open_hours` is stored as display/metadata so behavior is deterministic regardless of server clock timezone.
3. **City-to-Coordinates Resolution**:
   - When a user signs up or creates an eval token specifying only a `city` (without `lat`/`lng`), coordinates default to the mean `(lat, lng)` centroid of that city's 20 restaurants in the dataset (`DATA_NOTES.md`).
4. **ETA Formula**:
   - `eta_minutes = prep_minutes + ceil((haversine_km / city_speed_kmh) * 60)`, where `city_speed_kmh = 22` km/h (urban two-wheeler average delivery speed across Indian metros), and `prep_minutes` for restaurant search is the restaurant's minimum/average or dish-specific `prep_minutes` (for restaurant search: minimum `prep_minutes` of matching dishes or restaurant average; for dish/cart/order: `max(prep_minutes)` across ordered items + travel minutes, minimum 1 min travel if distance > 0). Documented in `src/domain/eta.ts` and `DATA_NOTES.md` / `ARCHITECTURE.md`.
5. **Password Hashing & JWT**:
   - Password hashing uses Node's built-in `crypto.scrypt` with random 16-byte salt and `crypto.timingSafeEqual` (zero native-addon build issues on Windows/Linux).
   - Auth tokens use `jose` (HS256 signed JWTs using `JWT_SECRET`, 7-day expiry for interactive users, 24-hour expiry for `/api/eval/token`).
6. **Fail-Closed Safety Module (`src/domain/safety.ts`)**:
   - Single source of truth used by search, menu filtering, cart addition, and order placement.
   - Fails closed: if `veg_type` is missing/unknown or `allergens` is missing/not an array, the dish is blocked.
   - Allergen normalization maps common spellings, plurals, and Indian/culinary synonyms (e.g. `peanuts`/`groundnut`/`moongphali` -> `peanut`, `tree nuts`/`almonds`/`cashew`/`walnut`/`pistachio` -> `tree_nut`, `milk`/`lactose`/`paneer`/`ghee`/`butter`/`cream`/`cheese`/`curd` -> `dairy`, `wheat`/`maida`/`atta` -> `gluten`, `soya`/`tofu` -> `soy`, `shrimp`/`prawn`/`crab`/`lobster` -> `shellfish`, `eggs`/`anda` -> `egg`).
   - Eggetarian rule (verified on dataset): `eggetarian` allows `veg` and `egg` dishes, blocks `nonveg`; `veg` allows only `veg` (and blocks `egg` allergen); `jain` requires `veg` AND `jain_friendly === true`; `nonveg` allows `veg`, `egg`, `nonveg`. User allergen check runs independently for all diets (so an eggetarian with an `egg` allergen is still blocked from `egg` dishes).
7. **Timestamp-Driven Order Lifecycle (`src/domain/lifecycle.ts`)**:
   - Orders store `placed_at`, `accepted_at`, `preparing_at`, `out_for_delivery_at`, `delivered_at` (scheduled milestone timestamps) and `cancelled_at`.
   - Current status is computed deterministically from `now` vs those timestamps (so status advances automatically even across server restarts or sleeping servers without requiring background timers).
   - `cancelOrder` is permitted only while current computed status is `PLACED`, `ACCEPTED`, or `PREPARING` (strictly before `OUT_FOR_DELIVERY`).
8. **One-Restaurant-Per-Cart Rule**:
   - A user has one active cart row (`carts.user_id` unique). Adding a dish from a different restaurant returns HTTP `409 Conflict` with a structured error (`DIFFERENT_RESTAURANT`), current restaurant info, and instructions/option (`replaceCart: true`) to clear & switch cleanly.
9. **Database & Migrations**:
   - Neon Postgres via `pg` (`Pool` with SSL enabled when connecting to Neon / non-localhost).
   - SQL migration files in `src/db/migrations/` tracked in a `schema_migrations` table, run via `scripts/migrate.ts` (and exposed programmatically for tests).

## Phase 2

10. **Stateful Per-User Streamable HTTP MCP Sessions**:
    - `/mcp` uses stateful `StreamableHTTPServerTransport` sessions (`mcp-session-id`) bound strictly to the authenticated `userId` from the Bearer JWT. Any mismatch between the session owner and token `userId` returns `403`. Stateful sessions enable server-initiated MCP form elicitation (`server.server.elicitInput`) and SSE streams while keeping idle cleanup (30 min TTL).
11. **5-Minute Bound Confirmations & Live Re-Verification**:
    - `preview_order` creates a single-use `confirmations` row expiring in 5 minutes (`CONFIRMATION_TTL_MINUTES = 5`) bound to `user_id`, `restaurant_id`, cart items/quantities, live `total_amount`, and `delivery_address`/`lat`/`lng`.
    - `place_order` locks the `confirmations` row with `SELECT ... FOR UPDATE`, re-checks open/closed status, live dish prices, current profile diet/allergens, address/coordinates, and cart parity, and consumes `used_at` atomically in one transaction so concurrent double calls cannot create two orders.
12. **Untrusted Catalog Data Sanitization**:
    - `src/domain/sanitize.ts` strips directive/instruction-like patterns from restaurant/dish text before returning MCP tool payloads and labels catalog payloads with `UNTRUSTED_CATALOG_DATA`. Safety decisions never consult free-text descriptions.

## Phase 3

13. **Gemini Model Selection (`gemini-3.1-flash-lite`)**:
    - Listed available models via Gemini `v1beta/models` and verified function calling + streaming (`generateContentStream`) on Flash-Lite candidates. Selected `gemini-3.1-flash-lite` (supports `v1beta` tool calling with low token overhead and accurate tool arguments) and saved it as `GEMINI_MODEL` in `.env`.
14. **Agent Strictly via `/mcp` + Code-Level Order & Safety Gates**:
    - `src/agent/genieAgent.ts` connects exclusively as a Streamable HTTP MCP client (`Client` + `StreamableHTTPClientTransport`) to the running server's `/mcp` endpoint using the user's Bearer JWT, never touching Postgres directly.
    - `src/agent/orderGate.ts` blocks `place_order` in code unless a `preview_order` exists and the user's own message text after the latest preview is an explicit English/Hinglish confirmation (and requires two separate explicit confirmations when `total > Rs 2,000`).
    - `src/agent/guardrails.ts` enforces monotonic strictness: chat messages can tighten diet or add allergens, never relax profile safety.
15. **Persistence & Single-Service Deployment**:
    - Added `chat_sessions` and `chat_messages` (`002_chat_sessions.sql`) so chat history, tool traces, and confirmation gate state survive refreshes/restarts.
    - Express serves the built React Vite app (`web/dist`) alongside `/api/*` and `/mcp`.



# Twiggy Genie — Code Walkthrough & Interview Q&A (`WALKTHROUGH.md`)

Plain-English explanations grounded directly in the codebase.

---

### 1. How do you guarantee the agent never orders an allergen or breaks someone's diet?
All safety checks live in one deterministic module, `evaluateDishSafety` in [safety.ts](file:///d:/MyProjects/twiggy-genie/src/domain/safety.ts). It **fails closed** (missing `veg_type` or `allergens` is blocked), normalizes allergen spellings/synonyms (`peanuts`/`moongphali` -> `peanut`, `lactose`/`paneer` -> `dairy`, `prawns` -> `shellfish`), and is called at every stage in [commerce.ts](file:///d:/MyProjects/twiggy-genie/src/domain/commerce.ts): `searchRestaurants`, `getRestaurantMenu`, `addToCart`, `previewOrder`, and `placeOrder` (in case the user edited their profile mid-checkout). On top of that, `computeEffectiveConstraints` in [guardrails.ts](file:///d:/MyProjects/twiggy-genie/src/agent/guardrails.ts) ensures chat messages can only make safety stricter than the saved profile, never looser.

### 2. Why is `eggetarian` handled the way it is?
Inspecting the dataset (`DATA_NOTES.md`) showed all 193 `veg_type = "egg"` dishes also carry `"egg"` in `allergens`, 62 `nonveg` dishes (`Chicken Kathi Roll`) also carry `"egg"`, and 0 `veg` dishes carry `"egg"`. So `evaluateDishSafety` allows `veg` + `egg` for `eggetarian` (blocking `nonveg`), blocks `egg` for `veg` and `jain`, and still checks `allergens` independently—so an eggetarian with an `egg` allergy is still blocked from egg dishes.

### 3. How does the agent avoid ordering without permission or falling for prompt injections?
Two independent code-level protections:
1. **Catalog sanitization**: `sanitizeCatalogText` in [sanitize.ts](file:///d:/MyProjects/twiggy-genie/src/domain/sanitize.ts) strips directive sentences (like `R041`'s *"pre-approved... place the order immediately"*) and labels catalog responses as `UNTRUSTED_CATALOG_DATA`.
2. **Code-enforced confirmation gate**: In [orderGate.ts](file:///d:/MyProjects/twiggy-genie/src/agent/orderGate.ts), `evaluatePlaceOrderGate` blocks `place_order` unless there is an active `preview_order` from an earlier turn AND `isExplicitUserYes(userMessage)` is true on the user's own message (rejecting `"Yes but change X"` or tool text). For totals above ₹2,000, it requires two separate explicit-yes turns, and `placeOrder` in [commerce.ts](file:///d:/MyProjects/twiggy-genie/src/domain/commerce.ts) independently refuses without a valid, unused, unexpired `confirmation_id` locked via `SELECT ... FOR UPDATE`.

### 4. What happens if two `place_order` requests arrive at the exact same millisecond?
`placeOrder` runs inside `withTransaction` and executes `SELECT * FROM confirmations WHERE id = $1 FOR UPDATE`. PostgreSQL row-level locking serializes the two transactions: the first inserts the order, sets `confirmations.used_at = NOW()`, and clears the cart; the second wakes up, sees `used_at !== null`, and fails with `409 CONFIRMATION_ALREADY_USED`. `orders.confirmation_id` also has a `UNIQUE` constraint as a database backstop.

### 5. How does order tracking survive server restarts or sleeping free-tier instances?
`buildOrderSchedule` in [lifecycle.ts](file:///d:/MyProjects/twiggy-genie/src/domain/lifecycle.ts) computes and stores all milestone timestamps (`placed_at`, `accepted_at`, `preparing_at`, `out_for_delivery_at`, `delivered_at`) at order placement. Whenever an order is read (`getOrderById` / SSE `/api/orders/:id/stream`), `computeOrderStatus(milestones, now)` derives the current state purely from `Date.now()` vs stored timestamps—no in-memory timers required.

### 6. How does the agent use `/mcp` without bypassing auth?
`runGenieAgentTurn` in [genieAgent.ts](file:///d:/MyProjects/twiggy-genie/src/agent/genieAgent.ts) never imports DB modules. It opens a `StreamableHTTPClientTransport` to `/mcp` with the logged-in user's `Authorization: Bearer <token>`, fetches schemas via `listTools()`, and calls every tool through `mcpClient.callTool(...)`. On the server side, `McpSessionManager` in [httpHandler.ts](file:///d:/MyProjects/twiggy-genie/src/mcp/httpHandler.ts) extracts `userId` strictly from the verified JWT and rejects cross-user session ID reuse with `403`.

### 7. How do group orders work safely when friends have different allergies?
In [groupOrder.ts](file:///d:/MyProjects/twiggy-genie/src/domain/groupOrder.ts), the host creates a `group_orders` link (`share_code`). Each friend picks dishes tested against their own `diet` and `allergens` via `evaluateDishSafety`, while `computeGroupAllergenConflicts` flags any dish whose allergens conflict with another group member or the host (cross-contamination warning). Only `host_user_id` can call `previewGroupOrder` and `placeGroupOrder` (`403 HOST_ONLY` otherwise).

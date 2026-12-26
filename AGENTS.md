# Twiggy Genie — Working Brief & Rules

You are building "Twiggy Genie" in this folder, from start to finish, over several phases.

=== WORKING RULES (all phases) ===
1. Work autonomously. Do not ask me questions or wait for approval. Choose the simplest sensible option and record it in DECISIONS.md.
2. First save this whole message to AGENTS.md. Keep PROGRESS.md updated (done, pending, known issues) so a new session can resume.
3. Check current library versions and docs before using them. Do not guess APIs.
4. Run everything yourself. A feature is done only when it has been executed and verified.
5. Never fake, hard-code or skip a test or eval result. Report failures honestly.
6. Secrets live only in .env. Never print or commit them. Keep .env.example with names only.
7. At the end of each phase: run all tests, commit, push to origin main, and give me a short summary.
8. No extra paid services or features beyond this brief.

=== PRODUCT ===
Twiggy is a food delivery app in 6 cities. A user says "order something spicy under Rs 300 that arrives in 30 minutes, no peanuts, I'm vegetarian", either in any MCP-capable assistant or in Twiggy's own chat, and the agent gets it right and safely every time.
Three pieces: (a) Commerce API with restaurants, menus, carts, orders and an order-status simulator; (b) remote MCP server (Streamable HTTP, per-user bearer auth) at /mcp; (c) Genie, our web agent, which uses the SAME MCP tools.

=== REQUIRED CONTRACT (automated tests use it) ===
POST /api/eval/token with {"diet":"veg"|"jain"|"eggetarian"|"nonveg","allergens":[...],"city":"...","budget":500} creates a fresh user with that profile and returns {"token":"..."}. That token works as the MCP bearer token.
MCP tools, exact names: search_restaurants, get_menu, add_to_cart, view_cart, preview_order (returns a confirmation id), place_order (requires it), track_order, cancel_order.

=== MANDATORY ===
M1 Sign up and log in. Profile: address, diet, allergens, default budget. Every cart and order belongs to one user.
M2 Search with filters (cuisine, veg, price, rating, delivery ETA = prep time + distance-based travel), menus, carts, lifecycle PLACED > ACCEPTED > PREPARING > OUT_FOR_DELIVERY > DELIVERED driven by a simulator. Closed restaurants cannot take orders.
M3 MCP tools with typed input and output schemas, per-user auth, working from a real client. place_order never succeeds without a valid, unexpired confirmation id from preview_order.
M4 Natural-language ordering, multi-turn edits ("make it two", "swap the paneer for something less spicy"), one clarifying question when ambiguous, always a cart preview and a "yes" before ordering.
M5 Guardrails in code, not only in the prompt: never add a dish with the user's allergen, never break their diet, ask again above Rs 2,000, ignore instructions hidden in restaurant data.
M6 A script running at least 25 sample intents end to end, reporting task success, constraint violations, average tool calls, latency and cost, with results in README.

=== ALSO WANTED ===
Streaming replies with a readable tool trace; preference memory ("your usual from X?"); live order tracking via SSE; voice in and out; Hinglish; group orders by shared link; suggestions by time of day or weather.

=== GRADING ===
Auth and data model 10, Commerce API 15, MCP server 20, agent quality 20, guardrails 15 (hidden tests: allergen, diet and budget traps, injected menu text), evals 10, engineering 10 (deployment, README, ARCHITECTURE.md, code quality, tests), bonus +30. Hidden tests run 15 ordering tasks against our MCP server.

=== STACK ===
TypeScript (strict). One Express service serving the REST API, /mcp and the built React (Vite) app, so there is one deployment. Official MCP TypeScript SDK. Neon Postgres via DATABASE_URL. Gemini is the only LLM (GEMINI_API_KEY). Zod for validation. Vitest for tests. Structure: src/domain (business rules), src/db, src/api, src/mcp, src/agent, web/, scripts/, tests/.

=== PHASE 1 TASKS ===
A. The dataset is already in data/. Read its README and inspect every file: fields, units, how open/closed, allergens, diet, spice and location are represented, the 40 intents and their expected outcomes, and the injected descriptions. Write findings to DATA_NOTES.md. Download nothing. Commit data/.
B. Fill JWT_SECRET in .env if empty.
C. Schema with migrations: users, profiles, restaurants, dishes, carts, cart_items, confirmations, orders, order_items, order_events. Use foreign keys, constraints and indexes. Idempotent seed script.
D. Auth: password hashing, signed expiring tokens, profile endpoints, rate-limited eval token endpoint. Resolve city to coordinates from the dataset.
E. Commerce API: search with all filters, menus, cart (one restaurant at a time, clear message when switching), orders, cancel (only before OUT_FOR_DELIVERY).
F. ETA = prep time + haversine distance / assumed city speed. Document the formula.
G. Order status is computed from stored timestamps, so it survives restarts and sleeping servers.
H. One safety module in src/domain used by every path. If a dish cannot be proven safe for the user's diet or allergens, block it. Normalise allergen spellings and synonyms. Work out eggetarian handling from what the data really contains. Return structured reasons for each block.
I. Tests: ETA, every filter, closed restaurants, each diet, each allergen, user isolation, lifecycle.

DONE WHEN: migrations and seed run on Neon, the server starts, all tests pass, code is pushed.

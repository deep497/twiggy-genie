# Twiggy Genie

Food delivery commerce API, remote MCP server (`/mcp`), and AI ordering agent ("Genie") across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`).

## Current Status
- **Phase 1 (Complete)**: Postgres schema & migrations, idempotent dataset seed (120 restaurants, 3,000 dishes), auth & rate-limited `/api/eval/token`, fail-closed safety domain module, Haversine ETA, timestamp-driven order lifecycle, Commerce REST API, and Vitest suite.

## Setup

1. Copy `.env.example` to `.env` and fill in `DATABASE_URL`, `GEMINI_API_KEY`, and `JWT_SECRET`.
2. Install dependencies, migrate, and seed:
   ```bash
   npm install
   npm run db:migrate
   npm run db:seed
   ```
3. Run checks and start server:
   ```bash
   npm run typecheck
   npm run build
   npm test
   npm start
   ```

## Delivery ETA Formula

- `distance_km = haversine(restaurant.lat, restaurant.lng, user.lat, user.lng)` (Earth radius `6371` km)
- `travel_minutes = distance_km <= 0 ? 0 : max(1, ceil((distance_km / 22) * 60))` (`ASSUMED_CITY_SPEED_KMH = 22` km/h)
- `eta_minutes = prep_minutes + travel_minutes`

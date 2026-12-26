# Deploying Twiggy Genie on Render (Free Web Service)

Twiggy Genie runs as a **single Express service** serving the REST API (`/api/*`), remote Streamable HTTP MCP server (`/mcp`), and the built React Vite app (`web/dist`) from one deployment.

---

## Option 1: Render Blueprint (`render.yaml`)

1. Push this repository to GitHub (`main` branch).
2. In the Render Dashboard, click **New + -> Blueprint** and connect the repository.
3. Render reads [render.yaml](file:///d:/MyProjects/twiggy-genie/render.yaml) automatically.
4. Provide the two secret environment variables when prompted:
   - `DATABASE_URL` (your Neon Postgres connection string)
   - `GEMINI_API_KEY` (your Google AI Studio Gemini API key)
   *(Render auto-generates `JWT_SECRET` and pre-fills `GEMINI_MODEL`, `NODE_ENV`, and `PORT`.)*

---

## Option 2: Manual Web Service Setup in Render Dashboard

Enter these exact settings in **New + -> Web Service**:

| Field | Value |
|---|---|
| **Language / Runtime** | `Node` |
| **Branch** | `main` |
| **Build Command** | `npm install && npm --prefix web install && npm run build:all` |
| **Start Command** | `npm run db:migrate && npm run db:seed && npm start` |
| **Health Check Path** | `/health` |
| **Instance Type** | `Free` |

### Environment Variables

| Variable Name | Required | Value / Notes |
|---|---|---|
| `DATABASE_URL` | Yes | Neon PostgreSQL connection string (`postgresql://...?sslmode=require`) |
| `GEMINI_API_KEY` | Yes | Google Gemini API key |
| `GEMINI_MODEL` | Yes | `gemini-3.1-flash-lite` |
| `JWT_SECRET` | Yes | Random >= 32 char secret for signing HS256 JWTs |
| `NODE_ENV` | Yes | `production` |
| `PORT` | Auto | Provided by Render automatically (`10000` default); `src/server.ts` reads `process.env.PORT` |
| `EVAL_RATE_LIMIT_MAX` | Optional | Requests/min for `POST /api/eval/token` (default `120`) |

---

## Post-Deploy Smoke Check

Once live at `https://<your-service>.onrender.com`:

```bash
# 1. Health check (verifies Express + Neon Postgres)
curl -s https://<your-service>.onrender.com/health

# 2. Mint a test bearer token
curl -s -X POST https://<your-service>.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'

# 3. Verify remote MCP server with Inspector CLI
npx @modelcontextprotocol/inspector --cli https://<your-service>.onrender.com/mcp \
  --transport http \
  --header "Authorization: Bearer <TOKEN>" \
  --method tools/list --strict
```

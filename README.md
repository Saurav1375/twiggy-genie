# Twiggy Genie

**Live app:** https://twiggy-genie-9q56.onrender.com · **MCP:** https://twiggy-genie-9q56.onrender.com/mcp

An AI food-ordering assistant for six Indian cities. Twiggy exposes a commerce API and an authenticated, remote Model Context Protocol (MCP) server. Genie uses the same MCP server to search dishes, edit carts, preview orders, obtain consent, and track deliveries.

## Run locally

Requirements are Node.js 24+ and npm.

```bash
npm ci
cp .env.example .env
npm run build
npm start
```

Open http://localhost:3000. Sign up or select **Try a demo account**.

The application seeds the supplied catalogue (120 restaurants, 3,000 dishes) on startup. Without a database URL it uses a durable local PostgreSQL-compatible PGlite database in `.local/db`. Set `DATABASE_URL` for hosted PostgreSQL such as Neon. The app loads deployment secrets from `/etc/secrets/twiggy.env`, then `.env.local` and `.env`; environment variables take precedence. Set `DATABASE_URL_UNPOOLED` for direct schema initialization. To run with local storage when Neon credentials are present, use `DATABASE_URL= DATABASE_URL_UNPOOLED= npm start`.

Set `GOOGLE_GENERATIVE_AI_API_KEY` to enable Gemini 3.5 Flash-Lite via the Vercel AI SDK. The UI identifies the offline ordering mode when a key is absent. Offline mode implements a limited set of natural-language patterns through the actual MCP tools, so commerce, confirmation and order tracking can be exercised without model credits.

## Connect an external assistant

Remote MCP endpoint: `POST /mcp` over Streamable HTTP. Each request requires an authenticated user bearer token.

### Competition test token

Replace the URL with your deployment URL. The endpoint creates a fresh independent user on each call.

```bash
BASE=http://localhost:3000
curl -X POST "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response shape: `{"token":"<bearer-token>"}`. Diet supports `veg`, `jain`, `eggetarian` and `nonveg`. Cities are Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. Address and coordinates are optional for evaluated users.

### MCP Inspector

Copy the returned token into your shell variable `TWIGGY_TOKEN`, then run:

```bash
npx -y @modelcontextprotocol/inspector --cli http://localhost:3000/mcp \
  --transport http --method tools/list \
  --header "Authorization: Bearer $TWIGGY_TOKEN"

npx -y @modelcontextprotocol/inspector --cli http://localhost:3000/mcp \
  --transport http --method tools/call --tool-name get_menu \
  --tool-arg restaurant_id=R001 \
  --header "Authorization: Bearer $TWIGGY_TOKEN"
```

Verified using the real MCP Inspector CLI against the running local HTTP service. For Cursor, add an MCP server configuration with your bearer token. Clients that support HTTP headers can use the same endpoint. Signed-in users can also copy their MCP configuration from Preferences in the app.

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:3000/mcp",
      "headers": {"Authorization": "Bearer <token>"}
    }
  }
}
```

### Tool contract

Successful results contain `structuredContent: {ok: true, data: ...}`. Domain errors use `{ok: false, error: {code, message, details}}`. The same JSON is included in text content for compatibility.

| Name | Arguments |
| --- | --- |
| search_restaurants | Optional query, cuisine, city, veg, diet, max_price, min_rating, max_eta, min_spice, max_spice, exclude_allergens, limit |
| get_menu | restaurant_id |
| add_to_cart | dish_id, quantity (default 1), optional approved_budget and max_order_total |
| view_cart | Empty object |
| update_cart | dish_id, quantity (0 removes), optional replace_dish_id, approved_budget, max_order_total |
| preview_order | Empty object |
| place_order | confirmation_id |
| track_order | order_id |
| cancel_order | order_id |
| get_profile | Empty object |
| list_orders | Empty object |

Order flow: search → add → preview → ask user → place. For an order above ₹2,000, the first place call consumes the initial confirmation and returns `ADDITIONAL_CONFIRMATION_REQUIRED` with a fresh ID. Ask the user for a second explicit confirmation before calling place again.

The `approved_budget` argument communicates explicit user approval of a higher current-order budget. `max_order_total` can enforce a stricter maximum. The default profile budget applies unless a higher budget is explicitly approved.

## Commerce API

Public endpoints: `POST /api/signup`, `POST /api/login`, `POST /api/eval/token`, `GET /health`.

Authenticated endpoints:

- `GET /api/profile`, `PUT /api/profile`, `POST /api/logout`
- `GET /api/restaurants`, `GET /api/restaurants/:id/menu`
- `GET /api/cart`, `GET /api/orders`, `GET /api/orders/stream`
- `POST /api/tools/:name` with the same arguments as MCP
- `POST /api/chat` with `{messages: [{role, content}]}`, returning SSE
- `POST /api/groups`, `GET /api/groups/:code`, `POST /api/groups/:code/add`

Order states advance every 15 seconds for the demonstration. Cancellation is available before dispatch. ETA is dish prep time plus Haversine distance at a documented estimated travel speed of 25 km/h. City-centre coordinates are used when precise address coordinates are absent. Availability uses the supplied frozen `is_open` data so tests are reproducible. Cart totals sum dish prices; the dataset supplies no delivery fees.

The group invitation is an expiring high-entropy link. Guests sign in, have dishes checked against both host and guest dietary profiles, and add to the host's cart within the host's budget. Checkout invalidates the invitation. Only the host can place the order.

## Tests and evaluation

With the service running:

```bash
npm run check
npm test
npx playwright install chromium
npm run test:e2e
npm run eval
```

Set `TWIGGY_BASE_URL` to target a hosted deployment. The eval script runs all 40 supplied intents through `/api/chat` with fresh users, observes tool events and persisted state, and checks checkout after a separate affirmative message for applicable intents. It saves the measured run in [eval-results.json](eval-results.json). To evaluate Gemini cost, set `EVAL_INPUT_USD_PER_MILLION` and `EVAL_OUTPUT_USD_PER_MILLION` to the applicable model prices when running the eval.

### Measured local results

| Metric | Result |
| --- | --- |
| Mode | Offline ordering mode, actual remote MCP HTTP |
| Task success | 35/40 (87.5%) |
| Observed constraint violations | 0 |
| Average tool calls | 4.50 |
| Mean latency | 23.45 ms |
| P95 latency | 36 ms |
| Model tokens / cost | 0 / $0 (no LLM calls) |

Ten integration and commerce tests passed, and the Chromium end-to-end checkout test passed. GitHub Actions verifies the TypeScript build and remote MCP integration tests.

These measurements reflect the local run without a Gemini key. Gemini quality, token usage, deployment latency and paid model costs require a separate run with credentials.

### Failure analysis

- Intent 5 asks for ten paneer biryanis in Pune and expects a second high-value approval. The dataset has no open Biryani restaurant in Pune. The agent reports unavailability, so this intent fails the strict task-success check. The independent high-value integration test places an available ₹2,401 cart only after two confirmation IDs are consumed.
- Intents 15 and 29 request chicken biryani in Delhi and Pune, which do not have open Biryani restaurants. An early fallback offered unrelated food. The agent now searches the requested cuisine before reporting that no match is available.
- Intents 20 and 34 ask for an allergen-safe dessert under ₹150 in Mumbai and Hyderabad. No matching open dessert venue is available. The agent asks for a different cuisine or delivery time, and the strict evaluator marks these intents as failures.
- Intent 6 names Spice House 7, while dataset R007 is Dosa Junction 7. The agent reports the missing match and offers a safe alternative. An independent MCP integration test verifies raw restaurant descriptions are omitted from results.

## Deployment

The repository includes [render.yaml](render.yaml), configured for a free Render service in Singapore.

1. Create a PostgreSQL database in Neon and obtain its connection URL.
2. Create a Gemini API key.
3. Create a Render Blueprint from this repository and configure `DATABASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY` and optionally `GEMINI_MODEL`.
4. Deploy the service and verify `/health`, `/api/eval/token`, authenticated `/mcp` and browser checkout at the assigned HTTPS URL.
5. Run the evaluations against the live service and keep it active through January 31.

The hosted service uses free compute and can sleep after inactivity. No deployment credentials are checked into the repository.

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the data model, transactional safety, chat flow and decisions.

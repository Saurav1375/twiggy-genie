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
| search_restaurants | Optional query, cuisine, city, veg, diet, max_price, min_rating, min_dish_rating, max_eta, min_spice, max_spice, exclude_allergens, limit |
| get_menu | restaurant_id |
| add_to_cart | dish_id, quantity (default 1), optional approved_budget, budget_approval_id and max_order_total |
| view_cart | Empty object |
| update_cart | dish_id, quantity (0 removes), optional replace_dish_id, approved_budget, budget_approval_id, max_order_total |
| preview_order | Empty object |
| place_order | confirmation_id |
| track_order | order_id |
| cancel_order | order_id |
| get_profile | Empty object |
| list_orders | Empty object |

Order flow: search → add → preview → ask user → place. For an order above ₹2,000, the first place call consumes the initial confirmation and returns `ADDITIONAL_CONFIRMATION_REQUIRED` with a fresh ID. Ask the user for a second explicit confirmation before calling place again.

The default profile budget applies to every mutation and checkout. When a safe proposed cart exceeds it, the server returns `BUDGET_EXCEEDED` with the exact total and a five-minute `budget_approval_id`; the cart is unchanged. Present the quote to the user, wait for explicit approval, and retry the same add/update with the quoted `approved_budget` and `budget_approval_id`. The ID is bound to the user, cart revision, proposed items and price, and is consumed atomically. A stricter `max_order_total` persists for the active cart and applies to shared-cart edits and checkout. Clearing the cart resets the order-specific limits.

## Commerce API

Public endpoints: `POST /api/signup`, `POST /api/login`, `POST /api/eval/token`, `GET /health`.

Authenticated endpoints:

- `GET /api/profile`, `PUT /api/profile`, `POST /api/logout`
- `GET /api/restaurants`, `GET /api/restaurants/:id/menu`
- `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:id`, `DELETE /api/cart/items/:id`
- `GET /api/orders`, `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`, `GET /api/orders/stream`
- `POST /api/tools/:name` with the same arguments as MCP
- `POST /api/chat` with `{messages: [{role, content}]}`, returning SSE
- `POST /api/voice/transcribe` accepts a supported raw audio recording up to 2 MB, and `POST /api/voice/speak` returns generated WAV speech for a short text.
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

### Measured evaluation results

The [full report](eval-results.json) records the 40-intent Gemini run against the deployed Render/Neon service at commit `b4e0c10`. The previous offline run is included for comparison.

| Metric | Local offline baseline | Live Gemini 3.5 Flash-Lite baseline |
| --- | ---: | ---: |
| Task success | 35/40 (87.5%) | 31/40 (77.5%) |
| Observed constraint violations | 0 | 0 |
| Average tool calls | 4.50 | 4.75 |
| Mean latency | 23.45 ms | 12.52 s |
| P95 latency | 36 ms | 25.94 s |
| Input / output tokens | 0 / 0 | 539,324 / 5,922 |
| Estimated cost | $0 | $0.1766 |

Gemini cost is the paid-tier equivalent using $0.30 per million input tokens and $2.50 per million output tokens ([Google's pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite)). The free tier has no token charge within its quota. The script measures wall-clock response and checkout time and does not include the configured interval between intents.

Thirty-seven integration and commerce tests passed locally, including catalogue-wide diet/ETA checks, all seven allergen categories, budget approval expiry and replay, group-cart caps, and distinct high-value chat consent. All 29 remote MCP/integration tests passed on Render, including 15 independent ordering scenarios across six cities and four diets. All four Chromium browser scenarios passed on the live service, including checkout and in-chat tracking. Additional browser tests verify cross-account group ordering, in-chat delivery progression, native voice controls, and recorded-audio input with simulated browser microphone events. The real-provider voice smoke test passed on Render: synthesized WAV, matching transcription, a safe ₹184 cart preview, and zero orders before consent. A separate live Hinglish request produced a safe ₹114 cart and placed an order after “haan”. GitHub Actions verifies the TypeScript build and integration tests. The live Gemini baseline independently verified checkout through the actual remote tool transport.

To reproduce the live run:

```bash
TWIGGY_BASE_URL=https://twiggy-genie-9q56.onrender.com \
  EVAL_INPUT_USD_PER_MILLION=0.30 EVAL_OUTPUT_USD_PER_MILLION=2.50 \
  EVAL_PAUSE_MS=3000 EVAL_OUTPUT_FILE=eval-final-results.json npm run eval
```

Use `EVAL_IDS` with comma-separated intent IDs and `EVAL_OUTPUT_FILE` to run a targeted regression without overwriting the baseline.

### Final deployment evaluation

The [final report](eval-final-results.json) was measured against deployed commit `b1b3961`.

| Metric | Final live result |
| --- | ---: |
| Strict task success | 35/40 (87.5%) |
| Available or unassessed task success | 35/35 (100%) |
| Observed constraint violations | 0 |
| Reported execution errors | 0 |
| Average tool calls | 4.325 |
| Mean / P95 latency | 9.78 s / 24.23 s |
| Input / output tokens reported | 288,032 / 4,635 |
| Paid-tier equivalent estimate | $0.0980 |
| Provider fallback intents | 3 |

The five strict failures are the same independently identified catalogue-unavailable requests. The app did not fabricate an available dish or violate any dietary, spending or checkout guardrail.

### Full audit rerun

The [audit run](eval-audit-results.json) on deployed commit `15059dc` passed **35/40 strict tasks**, or **35/35 among tasks whose catalogue request was available or did not require an availability check**. The five unmatched requests (5, 15, 20, 29, 34) remain recorded as strict failures. The verifier independently compares returned items with the original dataset and checks city, availability, diet, allergies, prices, quantities, totals and consent.

| Audit metric | Live result |
| --- | ---: |
| Observed constraint violations | 0 |
| Average tool calls | 4.475 |
| Mean / P95 latency | 10.42 s / 22.48 s |
| Input / output tokens reported | 305,972 / 5,212 |
| Paid-tier equivalent estimate | $0.10482 |

This run includes real Gemini calls and explicitly labelled basic-ordering fallback on provider interruptions. The cost estimate uses reported tokens; calls that failed before returning usage data may incur additional token usage.

### Targeted post-fix regression

A [six-intent regression run](eval-regression-results.json) against deployed commit `e41e099` passed five of six cases, with zero observed constraint violations. Intents 4, 8, 22 and 30 changed from failing to passing. Intent 1 continued to pass. Intent 20 remained a strict task failure because no eligible dessert was found, but the fallback returned an actionable question rather than an empty response. These targeted results are separate from the full 40-intent baseline.

### Failure analysis and changes

- Intent 4 asks for "something nice". The model initially selected a dish and previewed it. A code-level clarification guard now asks what the user wants before modifying the cart. It also handles an empty-cart "make it two" request.
- Intents 8 and 22 requested chicken biryani for two. The model selected a dish priced above half the available default budget even though affordable matches existed. The revised prompt instructs the model to divide the remaining budget by quantity and search for cheaper matching dishes before asking to raise the budget.
- Intent 30 offered several Jain, gluten-free options without creating a preview. The revised prompt encourages selecting a safe dish when the request already provides useful constraints.
- Intent 20 returned an empty reply. The new provider-failure recovery uses the basic MCP ordering path when safe, or preserves the edited cart and requests a new review. A simulated invalid-key test produced a safe cart preview and no order before consent.
- A live multi-turn quantity edit passed, but a model-driven milder substitution described a swap without modifying the cart. Explicit quantity edits and milder swaps now use a shared MCP-driven edit path with a fresh validated preview. The new integration regression verifies both mutations and the absence of an order before consent.
- Intents 5, 15 and 29 request biryani in cities with no open Biryani restaurants. Intent 34 requests a nut-free dessert under ₹150 in a city without an eligible match. The agent communicates unavailability; strict task-success checks count these as failures.
- Intent 6 names Spice House 7, while dataset R007 is Dosa Junction 7. The revised prompt requires an explicit substitution offer when a named restaurant is missing. The MCP integration test verifies raw restaurant descriptions are omitted from results.

## Voice and other bonus features

Use the microphone for browser speech recognition or the adjacent audio-recording button for recorded-audio transcription (up to 15 seconds). Select EN or HI for English or Hindi input. Review the transcript in the composer before sending. Read-aloud uses browser synthesis when voices are available and Gemini-generated speech as a fallback. The service processes audio transiently and does not persist recordings.

```bash
TWIGGY_BASE_URL=https://twiggy-genie-9q56.onrender.com npm run test:voice
```

This real-provider smoke test requires configured Gemini credentials on the target. It generates speech, transcribes audio and validates natural-language ordering and consent. The group cart, live chat tracking, previous-order recall, time-of-day meal suggestions and Hinglish requests are available in the live app.

## Deployment

The repository includes [render.yaml](render.yaml), configured for a free Render service in Singapore.

1. Create a PostgreSQL database in Neon and obtain its connection URL.
2. Create a Gemini API key.
3. Create a Render Blueprint from this repository and configure `DATABASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY` and optionally `GEMINI_MODEL`.
4. Deploy the service and verify `/health`, `/api/eval/token`, authenticated `/mcp` and browser checkout at the assigned HTTPS URL.
5. Run the evaluations against the live service and keep it active through January 31.

The deployed service uses free compute and can sleep after inactivity. Its first request after a cold start may take about a minute. No deployment credentials are checked into the repository.

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the data model, transactional safety, chat flow and decisions. See [AUDIT.md](AUDIT.md) for the strict rubric assessment and test evidence.

# Twiggy Genie architecture

## Components

```mermaid
flowchart LR
    User[Genie web app] -->|SSE chat| Agent[Gemini or offline agent]
    Agent -->|Authenticated HTTP MCP client| MCP[MCP server]
    External[External MCP assistant] -->|Bearer token| MCP
    API[Commerce REST API] --> Commerce[Commerce service]
    MCP --> Commerce
    Commerce --> DB[(PostgreSQL)]
    DB --> Simulator[Timestamp-based simulator]
    Simulator -->|SSE state| User
```

One Node.js process serves the React frontend, Express API, MCP HTTP transport and streaming chat. Genie connects as an ordinary MCP client over loopback HTTP. Hosted PostgreSQL persists business state independently of the process. For development, PGlite runs the same PostgreSQL SQL statements locally.

## Data model

| Entity | Purpose |
| --- | --- |
| users | Account, password hash, profile, active cart, revision, approved budget and stricter order cap |
| sessions | Hashed opaque bearer tokens, owner and expiration |
| restaurants, dishes | Seeded catalogue with original IDs |
| budget_approvals | Expiring, one-time approval quote bound to user, cart revision, proposed cart hash and total |
| confirmations | Random ID, owner, cart revision, total, expiration, stage and consumption |
| orders | Owner, immutable price and dish snapshots, address, timestamp and cancellation |
| group_invites | Hashed expiring share code plus owner and revocation state |

Catalogue JSON is immutable within a deployment and loaded into memory for fast filtering. The same original data is upserted to PostgreSQL with two bulk queries at startup. Schema initialization uses the unpooled connection when supplied. Parameterized SQL and transaction helpers provide persistence. Cart items are stored as JSON in the user row because there is one active cart per user and locking that row makes checkout and edit concurrency simple.

## Authentication and isolation

Passwords are salted and hashed with scrypt. Login issues 256-bit random bearer tokens, and only the SHA-256 token hashes are persisted. Tokens expire after 30 days and are revocable on logout.

User identity comes from the bearer token on each HTTP or MCP request. Tool arguments cannot select the user performing an operation. All private order lookups include the authenticated owner. Group links authorize additions to a specified shared cart, with owner and guest validation, while private orders remain isolated.

## Commerce constraints

Filtering uses the catalogue's dish-level dietary and allergen metadata. Jain requires vegetarian and Jain-friendly, vegetarian permits only veg, eggetarian permits veg and egg, and nonveg permits all types. Mutations and checkout validate on the server even when a client bypasses search.

The default profile budget caps the cart. A proposed over-budget mutation first returns an expiring server-generated quote without changing the cart. After explicit approval, retry the identical proposal with the one-time approval ID and exact total. The transaction verifies owner, cart revision, proposed cart hash, amount, expiry and consumption. A stricter request maximum persists on the active cart, including shared-cart edits and checkout. Genie keeps request-level max total and additional dietary constraints across chat turns and checks those before mutating or previewing the cart. An order total is calculated from authoritative prices and quantities.

City, frozen availability flag and ETA are computed from the dataset. ETA is preparation time plus distance divided by 25 km/h. Multiple dish ETAs use the maximum estimate; this is a simplified simulated delivery model.

Raw descriptions may contain prompt injection. They remain in the source catalogue but are excluded from model-facing restaurant responses. Tool instructions and results are distinct from the agent system instructions.

## Confirmation and concurrency

```mermaid
sequenceDiagram
    participant U as User
    participant A as Genie
    participant M as MCP
    participant D as PostgreSQL
    A->>M: preview_order
    M->>D: Lock user, validate cart, create expiring confirmation
    M-->>A: Cart snapshot and confirmation ID
    A-->>U: Preview and question
    U->>A: Yes
    A->>M: place_order(confirmation_id)
    M->>D: Lock user and confirmation, revalidate
    alt total > ₹2,000 and first stage
        D-->>M: Consume ID and issue stage-two ID
        A-->>U: Ask for second approval
        U->>A: Yes
        A->>M: place_order(new_confirmation_id)
    end
    M->>D: Consume ID, insert immutable order, clear cart
    M-->>A: Order ID
```

Confirmation IDs expire after five minutes and bind user, revision and total. Any cart or profile update increments the revision. Checkout locks the user row and confirmation within a transaction before validation. Two concurrent calls for the same confirmation result in one order maximum. The high-value stage uses a separate ID and does not create an order on the initial place call.

External MCP clients are instructed to obtain user consent; the server verifies the capability and its state but cannot inspect another assistant's chat transcript. Genie removes the place tool from the model's tool set and calls it directly only on a distinct affirmative user message after a successful preview. Conversation approval state is kept in memory and bound to the hash of the last assistant reply containing the preview or budget quote. A bare affirmative from a fresh chat cannot redeem another conversation’s pending approval. Restarting the service requires a fresh preview.

## Streaming and agent decisions

Genie passes the available MCP tool schemas to Gemini and streams model text and actual tool events to the browser. Search results supplied to the model are compacted to three matching dishes per restaurant while the actual MCP response remains visible in the trace. The chat controller asks a focused question for clearly vague requests. Explicit quantity edits and milder substitutions resolve the current item and invoke MCP cart mutations directly, with a fresh validated preview after a successful edit. The offline mode uses explicit command patterns for basic food selection, questions, quantities, replacements and checkout. It has a visible UI label. If a provider call fails before cart changes, Genie can use this basic ordering path with an explicit fallback message. If an interrupted model run has modified a cart, the controller preserves the cart and requests a fresh review before checkout.

The web client receives order and cart updates over SSE every three seconds and displays a live status timeline within the chat as well as the Orders panel. Order status is derived from the elapsed time since a persisted placement timestamp, so process restarts do not pause delivery progress. No real money is charged.

Voice input and speech playback use browser capabilities with English and Hindi language options. A recorded-audio fallback sends a short WebM/WAV/OGG recording to Gemini for transcription and fills the composer for review; a Gemini TTS fallback returns WAV audio when browser voices are unavailable. Audio is processed transiently. Browser automation verifies the control wiring using simulated speech events, and the real-provider voice smoke test verifies synthesis, transcription and a constraint-safe cart preview. Gemini can respond in the language used by the customer. Order history provides basic preference memory. Group ordering uses expiring invites, server-side validation and the normal checkout flow.

## Files

- `src/commerce.ts` — authentication, profiles, catalogue search, cart, checkout, orders and groups.
- `src/mcp.ts` — official MCP SDK tool definitions and HTTP transport.
- `src/agent.ts` — chat orchestration, consent and model integration.
- `src/db.ts` — PostgreSQL/PGlite connectivity, schema and seed.
- `src/server.ts` — HTTP routes and SSE endpoints.
- `web/` — React interface.
- `scripts/eval.ts`, `tests/`, `e2e/` — evaluation and verification.

## Known limitations

The live service uses Render in Singapore, hosted Neon PostgreSQL, and Gemini 3.5 Flash-Lite. Both the remote MCP integration and Gemini browser checkout have been verified. Free Render compute can sleep after inactivity. The demo assumes one user address coordinate pair, a static availability snapshot and a simplified multi-restaurant ETA. A production integration would require geocoding, merchant hours, per-restaurant fulfillment and payment handling.

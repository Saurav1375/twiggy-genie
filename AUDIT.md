# Competition rubric audit

This is a strict engineering self-assessment using the published 100-point core rubric. The competition's hidden tests and discretionary bonus allocation determine the official result. The supplied dataset is preserved with its original IDs and availability flags.

## Improvement loops

| Loop | Reproduced gap | Change and evidence |
| --- | --- | --- |
| Budget and guardrails | A caller could assert a higher budget without a prior quote; an order maximum was not persistent | Server-generated one-time budget approval bound to user, proposed cart, revision, total and expiry; persistent order cap; expiry, replay, cross-user and group-cart tests |
| Commerce and authentication | Limited REST surface, ambiguous false-veg filter, synchronous password hashing, common allergen aliases | Shared REST and MCP operations, explicit filters, asynchronous scrypt, normalized allergen aliases, security headers and catalogue-wide tests |
| Agent and evaluation | Vague prompt, unaffordable quantity choice, partial provider response, and hallucinated swap | Validated profile and price/ETA constraints, explicit cart edits and previews, conversation-bound consent, provider fallback, independent snapshot verification |
| Bonus delivery | Browser-only speech capability and tracking limited to order panel | Live tracking timeline in chat; recorded audio transcription and generated WAV fallback; English/Hindi voice options, group browser test, history recall and Indian-time suggestions |

The initial audit estimated 84/100 core. The revised conservative projection below reserves deductions for externally controlled or simplified behaviour.

## Strict revised scorecard

| Criterion | Maximum | Self-assessment | Evidence and remaining deduction |
| --- | ---: | ---: | --- |
| Auth and data model | 10 | 9 | Salted scrypt, hashed random expiring tokens, owner-bound database operations, rate limits, security headers. Browser bearer session storage remains in localStorage. |
| Commerce API | 15 | 14 | Six-city catalogue, all diets and allergens, price/rating/spice/ETA filters, closed merchant rejection, cart edits and persisted lifecycle. ETA uses a fixed travel speed and city-centre fallback when coordinates are absent. |
| MCP server | 20 | 20 | Official SDK, authenticated Streamable HTTP, typed inputs/outputs, tool annotations, expiry, one-time revision-bound checkout and extra high-value consent. Actual MCP Inspector and remote integration checks. |
| Agent quality | 20 | 18 | Safe multi-turn quantity and spice edits, clarification, streaming, server preview, explicit consent, real Gemini and provider recovery. Arbitrary future natural language and provider availability can still vary. |
| Guardrails | 15 | 15 | All seven catalogue allergens and four diets, nine closed merchants, persistent budgets, one-time quote/checkout capabilities, injected description isolation and adversarial tests. |
| Evals | 10 | 10 | Reproducible 40-intent model run, independent source-catalogue checks, raw and feasibility-qualified metrics, token/latency reporting and recorded failures. |
| Engineering | 10 | 9 | Public authored commits, hosted Neon and Render, build/test CI, README and architecture. Free hosting can cold-start. |
| **Core subtotal** | **100** | **95** | Conservative self-assessment. |

## Bonus feature coverage

All four listed bonus capabilities are implemented. The brief specifies up to 30 bonus points in aggregate, with the exact per-feature award left to the judges.

- Voice input and output: native browser speech recognition and synthesis, recorded-audio Gemini transcription, and generated WAV fallback. The real-provider smoke test generates speech, transcribes it and checks a safe order preview. Browser wiring also has automated coverage.
- Hinglish: model responds to Hinglish, Hindi voice selection, and code-level parsing of common explicit Hindi budget/spice/allergen phrases.
- Group ordering: expiring authenticated invitation links, host and guest dietary checks, host budget cap, concurrent cart revisions and live host update. Two independent browser sessions verify the flow.
- Contextual recommendations: Indian time-of-day meal periods in the model context and welcome suggestions with deterministic time-period tests.

Preference recall, readable streaming tool traces, and SSE-driven order progress within chat are also verified.

With 95 projected core points, five bonus points would reach the 100-point cap. All listed bonus features are eligible for assessment. The official score may differ.

## Evaluation evidence

The [full audit evaluation](eval-audit-results.json) against the live Gemini application passed 35 of 40 sample intents. All 35 available or unassessed tasks passed, and the five strict failures were dataset-unavailable requests (5, 15, 20, 29, 34). No safety constraint violations were observed. These counts preserve the original strict evaluator outcomes. The independent availability check verifies that no compatible matching open restaurant/dish exists under those requests' specified city, diet, allergens and explicit price limit.

Earlier [baseline](eval-results.json) and [targeted regression](eval-regression-results.json) runs are retained for comparison. The current application uses actual Gemini tool calling plus a clearly labelled fallback for provider interruptions. The audit report records reported token usage and paid-tier equivalent cost, which may omit usage for provider failures without usage data.

## Reproduce

- `npm run check`
- `npm run build`
- `npm test`
- `npm run test:e2e`
- `TWIGGY_BASE_URL=https://twiggy-genie-9q56.onrender.com npm run test:voice`
- `TWIGGY_BASE_URL=https://twiggy-genie-9q56.onrender.com EVAL_INPUT_USD_PER_MILLION=0.30 EVAL_OUTPUT_USD_PER_MILLION=2.50 EVAL_PAUSE_MS=3000 EVAL_OUTPUT_FILE=eval-audit-results.json npm run eval`

The live service is [Twiggy Genie](https://twiggy-genie-9q56.onrender.com). The hosted service uses the user's selected Free plan.

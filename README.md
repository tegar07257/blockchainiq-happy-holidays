# Blockchain IQ tools for the Vercel AI SDK

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-enabled-3178C6.svg)

**Contest:** Blockchain IQ — Happy Holidays Build Contest · **Slot: Vercel AI SDK**

Give any Vercel AI SDK agent the ability to buy its own crypto market data.
Blockchain IQ sells data one HTTP call at a time over the **x402** protocol:
no API key, no account, no subscription — the agent pays per call in **USDC
on Base** by signing an EIP-3009 authorization, and the seller's facilitator
settles it. The agent's wallet never sends a transaction and pays no gas.

On top of the payment client, this package ships **9 ready-made AI SDK
tools** and a **pre-trade digest builder** that folds the paid data into a
compact, decision-ready risk summary.

## What makes this different

This client treats the 402 quote as **untrusted input** — a price and a
recipient named by a remote server — and defends the payer's wallet
accordingly:

- a **hard price cap** checked in exact integer arithmetic *before* anything
  is signed;
- the payment **asset pinned** to the canonical Base USDC contract, so a
  quote cannot redirect a signature to a different token;
- **origin binding** — payments go only to the configured API origin, over
  HTTPS (loopback excepted for local development), and redirects are
  rejected, so the signed request is never sent to a different origin;
- **settlement validation** — a transaction hash is only surfaced after the
  facilitator's report checks out (success, network, payer).

On top of that, the **pre-trade digest** is a pure function of the
payloads it is given: the same inputs always render the same risk dial,
movers, events and flags, so an agent's reasoning about market risk is
reproducible rather than improvised.

## Quickstart (exactly what the demo does)

```bash
# Clone this repository (Code → Clone on the repo page, or download the ZIP)
cd <the-folder-the-clone-or-download-created>
npm install
cp .env.example .env     # set EVM_PRIVATE_KEY to a Base wallet holding a little USDC
npm run demo             # one free call + one real paid call ($0.01) + the digest
npm test                 # offline test suite (16 tests, no network, no funds)
npm run agent            # optional: a full AI SDK agent loop (needs AI_GATEWAY_API_KEY)
```

Requirements: Node.js 20+, and a Base (chain 8453) wallet with a few cents
of USDC. The demo's paid call costs **$0.01**.

## Proof it works — a real paid call, settled on-chain

`npm run demo` was run against the live Blockchain IQ API on 2026-12-02.
The $0.01 market brief settled on Base mainnet:

| | |
|---|---|
| Amount | 0.01 USDC |
| Payer | `0xB5bdcAE48Da5b0EB34D2069F967F0dFb5BBa79e8` |
| Pay to | `0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e` |
| Settlement tx | `0x397ddef0c1be665f5fd17d85d5a530025a2df12692b39ac677155a7a7721e00b` |
| Block | 64994894 · status: success |
| Verify | https://basescan.org/tx/0x397ddef0c1be665f5fd17d85d5a530025a2df12692b39ac677155a7a7721e00b |

The payer's USDC balance dropped by exactly 0.01 and its ETH balance did not
move — the facilitator paid the gas, as x402 intends. (The call was executed
with this package's client; a later hardening pass — asset pinning, origin
binding, settlement validation — left the payment happy path unchanged, and
the offline suite re-verifies the signing flow on every run.) The brief the
call bought was folded into this digest:

```
## Pre-trade digest — as of 2026-12-02T05:29:13.513Z

**Risk dial: 45/100 (elevated)** across 4 tracked coins.
- Top gainer 24h: XRP -0.12%
- Top loser 24h: ETH -1.65%
- Largest 7d move: 3.04%

**Upcoming events (1):**
- 2026-12-04 08:30 — US jobs report [high, Macro]

**Risk flags (1):**
- 1 high-importance event in the next 48h: US jobs report (2026-12-04 08:30 ET)

_Market data and analysis, not investment advice._
```

## See it run

The digest above is the real output of the live paid call. The payment
machinery itself can be exercised with **no funds and no external
network** — the
offline suite drives the full 402 → sign → settle round trip against a
mock server and cryptographically verifies the signature it produces.
Actual output of `npm test`:

```
 RUN  v5.1.2

 ✓ test/x402.test.ts > BlockchainIqClient > passes free resources through without paying
 ✓ test/x402.test.ts > BlockchainIqClient > pays a 402 quote with a verifiable EIP-3009 signature and returns the settlement tx
 ✓ test/x402.test.ts > BlockchainIqClient > refuses a quote above the price cap before signing anything
 ✓ test/x402.test.ts > BlockchainIqClient > throws a clear error when a 402 carries no PAYMENT-REQUIRED header
 ✓ test/x402.test.ts > BlockchainIqClient > surfaces non-402 HTTP errors with their status
 ✓ test/x402.test.ts > BlockchainIqClient > throws when the PAYMENT-REQUIRED header is not valid base64 JSON
 ✓ test/x402.test.ts > BlockchainIqClient > throws when the PAYMENT-REQUIRED header decodes to non-JSON text
 ✓ test/x402.test.ts > BlockchainIqClient > refuses a quote naming an asset other than Base USDC
 ✓ test/x402.test.ts > BlockchainIqClient > refuses to pay a foreign origin before any request is made
 ✓ test/x402.test.ts > BlockchainIqClient > rejects a NaN price cap in the constructor
 ✓ test/x402.test.ts > BlockchainIqClient > refuses an astronomically large quote via exact integer comparison
 ✓ test/x402.test.ts > BlockchainIqClient > throws when the facilitator reports a failed settlement
 ✓ test/x402.test.ts > BlockchainIqClient > rejects a cleartext-HTTP baseUrl but allows loopback HTTP
 ✓ test/x402.test.ts > BlockchainIqClient > forbids redirects on both the quote and the signed request
 ✓ test/x402.test.ts > buildPreTradeDigest > picks movers, merges events in order, and scores risk by the documented heuristic
 ✓ test/x402.test.ts > buildPreTradeDigest > de-duplicates events and flags from extra payloads

 Test Files  1 passed (1)
      Tests  16 passed (16)
```

## The 9 tools

| Tool | Buys | Price |
|---|---|---|
| `blockchainIqBrief` | Market brief: BTC/ETH/SOL/XRP prices, 24h/7d/30d moves, next-48h events, risk flags | $0.01 |
| `blockchainIqCalendar` | Economic + crypto calendar with importance ratings | $0.03 |
| `blockchainIqEventRisk` | Focused near-term event-risk read | $0.05 |
| `blockchainIqMacro` | US macro indicators | $0.05 |
| `blockchainIqStablecoins` | USDC/EURC supply snapshot — a market liquidity gauge | $0.02 |
| `blockchainIqNetwork` | On-chain activity (txs, active addresses, fees) for one chain | $0.03 |
| `blockchainIqResource` | Any catalogue resource by path (free → $2.00, price-capped) | varies |
| `blockchainIqFreeSample` | Free sample — verify connectivity before spending | free |
| `blockchainIqPreTradeDigest` | Buys the brief (optionally the calendar too) and returns the digest as Markdown | $0.01+ |

Every *paid* tool result includes a **payment receipt** — amount, payer,
payee, and the on-chain settlement transaction hash when the facilitator
reports one — so an agent can account for exactly what it spent. Free calls
carry no receipt.

## Use it in your own agent

```ts
import { generateText, stepCountIs } from "ai";
import { createBlockchainIqClient, blockchainIqTools } from "vercel-ai-sdk-blockchainiq";

const client = createBlockchainIqClient({
  privateKey: process.env.EVM_PRIVATE_KEY as `0x${string}`,
  maxPriceUsd: 0.25, // hard per-call cap — see Safety
});

const { text } = await generateText({
  model: "openai/gpt-4o-mini",
  tools: blockchainIqTools(client),
  stopWhen: stepCountIs(6),
  prompt: "Prepare a pre-trade briefing for the next 48 hours.",
});
```

Or call the client directly, without the AI SDK:

```ts
const brief = await client.fetchResource("/api/x402/v1/brief");
console.log(brief.data);            // the paid payload
console.log(brief.payment?.txHash); // the settlement transaction
```

## How the payment works

1. The client requests a resource. If it is priced, the API replies
   **HTTP 402** with a base64 `PAYMENT-REQUIRED` header quoting the price
   (x402 v2, `exact` scheme).
2. The client checks the quote against its **price cap** and picks the Base
   (`eip155:8453`) rail.
3. It signs an EIP-3009 `transferWithAuthorization` for exactly the quoted
   amount, recipient and validity window, and retries with a
   `PAYMENT-SIGNATURE` header.
4. The facilitator settles the authorization on-chain and returns the data
   plus a `PAYMENT-RESPONSE` header carrying the settlement transaction
   hash, which the client surfaces as the payment receipt.

## Safety

- **Hard price cap.** A quote above `maxPriceUsd` (default $0.25) is refused
  *before anything is signed* — `PriceCapExceededError`. Amounts are compared
  as exact integers in atomic units, and the cap itself is validated (a NaN
  cap is rejected in the constructor). An agent can never be talked into an
  expensive call by a compromised or mispriced endpoint.
- **One rail, one asset.** Only Base USDC `exact` payments are accepted, and
  the quote must name the canonical Base USDC contract — a quote naming any
  other token is refused, so a signature can never be redirected to a
  different asset.
- **Origin-bound, HTTPS-only.** Payments are only ever made to the
  configured API origin; a caller- or model-supplied URL pointing anywhere
  else is refused before any request is made, redirects are rejected
  outright, and a cleartext-HTTP base URL is refused (loopback excepted
  for local development).
- **Bound authorizations.** Each signature is tied to the exact amount,
  recipient, asset and the validity window the server quoted (clamped to a
  one-hour maximum), with a random nonce — it cannot be replayed or
  redirected. The signed request is sent exactly once: a single-use nonce
  is never blindly retried.
- **Key hygiene.** The private key comes from configuration (env var), is
  never logged, and the examples are written for a fresh, low-balance
  wallet. There is no `.env` in this repository.
- **Trust boundary, stated plainly.** The payee of each payment is the one
  named in the API's own quote — it is bound into the signature, so it
  cannot be altered in transit, but a compromised API could name its own
  recipient. The per-call price cap is the bound on that exposure: with
  the default cap, a hostile quote can never take more than $0.25.

## Tests

`npm test` runs an offline vitest suite (16 tests) covering: free-resource
passthrough, a full 402 → sign → settle round trip in which the EIP-3009
signature is **cryptographically recovered and verified** and the settlement
tx is returned, price-cap refusal before signing, malformed-quote handling (missing header, invalid base64, non-JSON), asset pinning, foreign-origin refusal, cap validation and failed-settlement handling,
HTTP error surfacing, and the digest builder's mover/event/risk logic.

## Layout

```
src/x402.ts    the x402 v2 payment client (EIP-3009, price-cap guard)
src/tools.ts   the 9 Vercel AI SDK tools
src/digest.ts  the pre-trade digest builder + Markdown renderer
examples/demo.ts   free call + real $0.01 paid call + digest
examples/agent.ts  a full AI SDK agent that buys its own data
test/          offline vitest suite
```

## License

MIT — see [LICENSE](LICENSE).

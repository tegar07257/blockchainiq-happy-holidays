/**
 * Agent example: a Vercel AI SDK agent that buys its own market data.
 *
 *   cp .env.example .env   # wallet key + AI_GATEWAY_API_KEY
 *   npm run agent
 *
 * The model decides which Blockchain IQ tools to call; each paid call is
 * settled in USDC on Base via x402 from the wallet in .env, and every tool
 * result includes its payment receipt (amount + settlement tx hash), so the
 * agent can report exactly what it spent.
 */
import { generateText, stepCountIs } from "ai";
import { loadDotEnv, requirePrivateKey } from "./env.js";
import { createBlockchainIqClient, blockchainIqTools } from "../src/index.js";

loadDotEnv();

const client = createBlockchainIqClient({
  privateKey: requirePrivateKey(),
  maxPriceUsd: Number(process.env.BIQ_MAX_PRICE_USD ?? "0.25"),
});

const { text, steps } = await generateText({
  model: "openai/gpt-4o-mini",
  tools: blockchainIqTools(client),
  stopWhen: stepCountIs(6),
  prompt:
    "You are a trading-desk assistant. Prepare a short pre-trade briefing " +
    "for the next 48 hours: call the pre-trade digest tool first, then, if " +
    "the digest shows high or extreme risk, also fetch the event-risk " +
    "resource. Summarise the risk dial, the biggest movers, the events " +
    "that matter, and every risk flag. End with a line stating the total " +
    "USDC you spent on data, taken from the payment receipts.",
});

console.log(text);
console.log(`\n(Tool-calling steps: ${steps.length})`);

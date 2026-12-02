/**
 * Demo: one free call + one real paid call ($0.01) + the pre-trade digest.
 *
 *   cp .env.example .env   # put a Base wallet key with a little USDC in it
 *   npm run demo
 *
 * The wallet needs USDC on Base (chain 8453). The paid call in this demo is
 * the $0.01 market brief; the payment is signed locally (EIP-3009) and
 * settled by Blockchain IQ's facilitator — your wallet sends no transaction
 * and pays no gas.
 */
import { loadDotEnv, requirePrivateKey } from "./env.js";
import {
  createBlockchainIqClient,
  buildPreTradeDigest,
  renderDigestMarkdown,
  type BriefPayload,
} from "../src/index.js";

loadDotEnv();

const client = createBlockchainIqClient({
  privateKey: requirePrivateKey(),
  maxPriceUsd: Number(process.env.BIQ_MAX_PRICE_USD ?? "0.25"),
});

console.log(`Paying wallet: ${client.address}\n`);

// 1. Free sample — proves connectivity without spending anything.
const sample = await client.fetchResource("/api/x402/v1/sample");
console.log("Free sample call OK (no payment).");

// 2. Paid market brief — $0.01 in USDC on Base via x402.
const brief = await client.fetchResource<BriefPayload>("/api/x402/v1/brief");
if (brief.payment) {
  console.log(
    `Paid call settled: $${brief.payment.amountUsd.toFixed(2)} USDC on Base\n` +
      `  payer:       ${brief.payment.payer}\n` +
      `  payTo:       ${brief.payment.payTo}\n` +
      `  transaction: ${brief.payment.txHash ?? "(not reported)"}`,
  );
}

// 3. Fold the paid data into a decision-ready digest.
console.log(`\n${renderDigestMarkdown(buildPreTradeDigest(brief.data))}`);

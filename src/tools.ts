import { tool } from "ai";
import { z } from "zod";
import {
  BlockchainIqClient,
  type PaidResult,
} from "./x402.js";
import {
  buildPreTradeDigest,
  renderDigestMarkdown,
  type BriefPayload,
} from "./digest.js";

/**
 * Vercel AI SDK tools for the Blockchain IQ x402 pay-per-call data API.
 *
 * Give these to any `generateText` / `streamText` / `ToolLoopAgent` call and
 * the model can buy crypto market data one call at a time — prices, macro
 * indicators, the economic calendar, event risk, per-chain network activity
 * and stablecoin supply — paying in USDC on Base via x402 from the wallet
 * behind the client. No API key, no subscription: the wallet is the account.
 *
 * Every tool result carries the payment receipt (amount, payer, and the
 * on-chain settlement transaction hash) when a call was paid, so an agent
 * can audit its own spending.
 */
export function blockchainIqTools(client: BlockchainIqClient) {
  const call = <T = unknown>(path: string): Promise<PaidResult<T>> =>
    client.fetchResource<T>(path);

  return {
    blockchainIqBrief: tool({
      description:
        "Get the Blockchain IQ crypto market brief ($0.01, paid in USDC on " +
        "Base via x402): BTC, ETH, SOL and XRP prices with 24h/7d/30d moves " +
        "and market-cap rank, scheduled macro and crypto events in the next " +
        "48 hours, and short risk flags. Refreshed every minute. Use as the " +
        "opening call of a trading, portfolio or research loop.",
      inputSchema: z.object({}),
      execute: async () => call("/api/x402/v1/brief"),
    }),

    blockchainIqCalendar: tool({
      description:
        "Get the Blockchain IQ economic and crypto calendar ($0.03 via " +
        "x402): scheduled macro releases and crypto events with importance " +
        "ratings. Use to know what could move the market before it happens.",
      inputSchema: z.object({}),
      execute: async () => call("/api/x402/v1/calendar"),
    }),

    blockchainIqEventRisk: tool({
      description:
        "Get Blockchain IQ event risk ($0.05 via x402): a focused read on " +
        "near-term event risk for crypto markets. Pair with the market " +
        "brief before sizing a position.",
      inputSchema: z.object({}),
      execute: async () => call("/api/x402/v1/event-risk"),
    }),

    blockchainIqMacro: tool({
      description:
        "Get US macro indicators from Blockchain IQ ($0.05 via x402): the " +
        "rates and macro series that drive crypto risk appetite.",
      inputSchema: z.object({}),
      execute: async () => call("/api/x402/v1/macro"),
    }),

    blockchainIqStablecoins: tool({
      description:
        "Get the Circle USDC and EURC snapshot from Blockchain IQ ($0.02 " +
        "via x402): stablecoin supply — a liquidity gauge for the whole " +
        "crypto market.",
      inputSchema: z.object({}),
      execute: async () => call("/api/x402/v1/stablecoins"),
    }),

    blockchainIqNetwork: tool({
      description:
        "Get on-chain network activity for one chain from Blockchain IQ " +
        "($0.03 via x402): transactions, active addresses and fees for the " +
        "chain's latest complete day.",
      inputSchema: z.object({
        chain: z
          .string()
          .describe(
            "Chain slug from the catalogue, e.g. 'bitcoin-network', " +
              "'ethereum-network', 'solana-network'.",
          ),
      }),
      execute: async ({ chain }) =>
        call(`/api/x402/v1/network/${encodeURIComponent(chain)}`),
    }),

    blockchainIqResource: tool({
      description:
        "Fetch any resource from the Blockchain IQ catalogue by path " +
        "(catalogue: https://www.blockchainiq.co/api/x402/v1). Prices " +
        "range from free to $2.00 per call, paid in USDC on Base via " +
        "x402; the client refuses quotes above its configured price cap. " +
        "Free resources (catalogue, sample, free dashboards) need no " +
        "payment.",
      inputSchema: z.object({
        path: z
          .string()
          .describe(
            "Catalogue resource path, e.g. '/api/x402/v1/brief', " +
              "'/api/x402/v1/macro', '/api/x402/v1/stablecoins/history'.",
          ),
      }),
      execute: async ({ path }) => call(path),
    }),

    blockchainIqFreeSample: tool({
      description:
        "Get the free Blockchain IQ sample (no payment): Bitcoin network " +
        "activity for its latest single day. Use to verify connectivity " +
        "before spending on paid calls.",
      inputSchema: z.object({}),
      execute: async () => call("/api/x402/v1/sample"),
    }),

    blockchainIqPreTradeDigest: tool({
      description:
        "Buy the market brief ($0.01 via x402) and fold it into a compact " +
        "pre-trade digest: a 0–100 risk dial, the top gainer and loser, " +
        "the largest 7d move, upcoming events and every risk flag — " +
        "rendered as Markdown. One call, decision-ready output. Set " +
        "includeCalendar to also buy the calendar ($0.03) and merge its " +
        "events into the digest.",
      inputSchema: z.object({
        includeCalendar: z
          .boolean()
          .default(false)
          .describe("Also buy the $0.03 calendar and merge its events."),
      }),
      execute: async ({ includeCalendar }) => {
        const brief = await call<BriefPayload>("/api/x402/v1/brief");
        const extras: BriefPayload[] = [];
        const payments = brief.payment ? [brief.payment] : [];
        if (includeCalendar) {
          const cal = await call<BriefPayload>("/api/x402/v1/calendar");
          if (cal.data) extras.push(cal.data);
          if (cal.payment) payments.push(cal.payment);
        }
        const digest = buildPreTradeDigest(brief.data as BriefPayload, extras);
        return {
          digest,
          markdown: renderDigestMarkdown(digest),
          payments,
          totalSpentUsd: payments.reduce((s, p) => s + p.amountUsd, 0),
        };
      },
    }),
  };
}

export type BlockchainIqTools = ReturnType<typeof blockchainIqTools>;

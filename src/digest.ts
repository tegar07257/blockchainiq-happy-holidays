/**
 * Pre-trade digest: turns raw Blockchain IQ payloads into a small,
 * decision-ready summary an agent (or a human) can act on before trading.
 *
 * The digest is deliberately deterministic — no LLM call — so it can run
 * inside any agent loop, cron job or risk check. It reads the market brief
 * (BTC/ETH/SOL/XRP prices, 24h/7d/30d moves, scheduled events, risk flags)
 * and, when supplied, merges the fuller calendar and event-risk payloads.
 */

export interface BriefCoin {
  symbol?: string;
  coinId?: string;
  price?: number;
  change24h?: number;
  change7d?: number;
  change30d?: number;
  marketCapRank?: number;
}

export interface BriefEvent {
  date?: string;
  time?: string;
  title?: string;
  category?: string;
  importance?: number;
}

export interface BriefPayload {
  data?: {
    asOf?: string;
    coins?: BriefCoin[];
    events?: BriefEvent[];
    flags?: string[];
  };
  flagCount?: number;
  eventCount?: number;
}

export interface PreTradeDigest {
  asOf?: string;
  /** 0 (calm) to 100 (extreme), computed by the documented heuristic below. */
  riskDial: number;
  riskLabel: "calm" | "elevated" | "high" | "extreme";
  topGainer?: { symbol: string; change24h: number };
  topLoser?: { symbol: string; change24h: number };
  /** Largest absolute 7-day move across the tracked coins, in percent. */
  maxWeeklyMovePct?: number;
  upcomingEvents: Array<{
    when: string;
    title: string;
    category?: string;
    importance: number;
    importanceLabel: "low" | "medium" | "high";
  }>;
  flags: string[];
  coinCount: number;
}

function importanceLabel(n: number): "low" | "medium" | "high" {
  return n >= 3 ? "high" : n === 2 ? "medium" : "low";
}

function collectEvents(payloads: BriefPayload[]): BriefEvent[] {
  const seen = new Set<string>();
  const out: BriefEvent[] = [];
  for (const p of payloads) {
    for (const e of p?.data?.events ?? []) {
      const key = `${e.date}|${e.time}|${e.title}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(e);
      }
    }
  }
  return out.sort((a, b) =>
    `${a.date ?? ""}T${a.time ?? ""}`.localeCompare(
      `${b.date ?? ""}T${b.time ?? ""}`,
    ),
  );
}

/**
 * Build the digest. `brief` is the market-brief payload (the data envelope
 * returned by the brief tool). `extras` may carry calendar and/or
 * event-risk payloads in the same envelope shape; their events and flags
 * are merged in and de-duplicated.
 *
 * Risk dial heuristic (0–100, clamped):
 *   start at 20
 *   +12 per risk flag from the brief (max +36)
 *   +10 per high-importance event, +5 per medium one, among the supplied
 *   events (max +30)
 *   +the largest absolute 7d move among tracked coins, in % (max +20)
 * Labels: <35 calm, 35–59 elevated, 60–79 high, >=80 extreme.
 * It is a triage signal, not investment advice.
 */
export function buildPreTradeDigest(
  brief: BriefPayload,
  extras: BriefPayload[] = [],
): PreTradeDigest {
  const coins = brief?.data?.coins ?? [];
  const flags = [...(brief?.data?.flags ?? [])];
  for (const p of extras) {
    for (const f of p?.data?.flags ?? []) {
      if (!flags.includes(f)) flags.push(f);
    }
  }
  const events = collectEvents([brief, ...extras]);

  let topGainer: PreTradeDigest["topGainer"];
  let topLoser: PreTradeDigest["topLoser"];
  let maxWeeklyMovePct: number | undefined;
  for (const c of coins) {
    const symbol = (c.symbol ?? c.coinId ?? "?").toUpperCase();
    if (typeof c.change24h === "number") {
      if (!topGainer || c.change24h > topGainer.change24h) {
        topGainer = { symbol, change24h: c.change24h };
      }
      if (!topLoser || c.change24h < topLoser.change24h) {
        topLoser = { symbol, change24h: c.change24h };
      }
    }
    if (typeof c.change7d === "number") {
      const m = Math.abs(c.change7d);
      if (maxWeeklyMovePct === undefined || m > maxWeeklyMovePct) {
        maxWeeklyMovePct = m;
      }
    }
  }

  let dial = 20;
  dial += Math.min(36, flags.length * 12);
  let eventPoints = 0;
  for (const e of events) {
    const imp = e.importance ?? 1;
    eventPoints += imp >= 3 ? 10 : imp === 2 ? 5 : 0;
  }
  dial += Math.min(30, eventPoints);
  if (maxWeeklyMovePct !== undefined) {
    dial += Math.min(20, Math.round(maxWeeklyMovePct));
  }
  const riskDial = Math.max(0, Math.min(100, dial));
  const riskLabel =
    riskDial >= 80
      ? "extreme"
      : riskDial >= 60
        ? "high"
        : riskDial >= 35
          ? "elevated"
          : "calm";

  return {
    asOf: brief?.data?.asOf,
    riskDial,
    riskLabel,
    topGainer,
    topLoser,
    maxWeeklyMovePct,
    upcomingEvents: events.map((e) => ({
      when: `${e.date ?? "?"} ${e.time ?? ""}`.trim(),
      title: e.title ?? "(untitled event)",
      category: e.category,
      importance: e.importance ?? 1,
      importanceLabel: importanceLabel(e.importance ?? 1),
    })),
    flags,
    coinCount: coins.length,
  };
}

/** Render a digest as compact Markdown for logs, chats and agent context. */
export function renderDigestMarkdown(d: PreTradeDigest): string {
  const pct = (n: number) => `${n > 0 ? "+" : ""}${n}%`;
  const lines: string[] = [
    `## Pre-trade digest${d.asOf ? ` — as of ${d.asOf}` : ""}`,
    ``,
    `**Risk dial: ${d.riskDial}/100 (${d.riskLabel})** across ${d.coinCount} tracked coins.`,
  ];
  if (d.topGainer) {
    lines.push(`- Top gainer 24h: ${d.topGainer.symbol} ${pct(d.topGainer.change24h)}`);
  }
  if (d.topLoser) {
    lines.push(`- Top loser 24h: ${d.topLoser.symbol} ${pct(d.topLoser.change24h)}`);
  }
  if (d.maxWeeklyMovePct !== undefined) {
    lines.push(`- Largest 7d move: ${d.maxWeeklyMovePct}%`);
  }
  if (d.upcomingEvents.length > 0) {
    lines.push(``, `**Upcoming events (${d.upcomingEvents.length}):**`);
    for (const e of d.upcomingEvents) {
      lines.push(
        `- ${e.when} — ${e.title} [${e.importanceLabel}${e.category ? `, ${e.category}` : ""}]`,
      );
    }
  }
  if (d.flags.length > 0) {
    lines.push(``, `**Risk flags (${d.flags.length}):**`);
    for (const f of d.flags) lines.push(`- ${f}`);
  }
  lines.push(``, `_Market data and analysis, not investment advice._`);
  return lines.join("\n");
}

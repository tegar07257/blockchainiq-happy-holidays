import { describe, it, expect, vi, afterEach } from "vitest";
import { recoverTypedDataAddress } from "viem";
import {
  BlockchainIqClient,
  BlockchainIqError,
  PriceCapExceededError,
} from "../src/x402.js";
import { buildPreTradeDigest, renderDigestMarkdown } from "../src/digest.js";

// The well-known public Anvil/Hardhat development account #0. It is a
// published test key that controls no real funds — used here only so the
// tests can verify real EIP-3009 signatures without any secret.
const TEST_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const TEST_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = "0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e";
const SETTLEMENT_TX = `0x${"ab".repeat(32)}`;

const b64 = (v: unknown) =>
  Buffer.from(JSON.stringify(v), "utf-8").toString("base64");

function quoteResponse(amount: string): Response {
  const terms = {
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        amount,
        asset: USDC_BASE,
        payTo: PAY_TO,
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2" },
      },
      {
        scheme: "exact",
        network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        amount,
        asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        payTo: "HJF8qQWbgwHM3yzVSnsGDupTaZ2mfpjwwyzUfgqwvZUu",
        maxTimeoutSeconds: 300,
        extra: {},
      },
    ],
  };
  return new Response(JSON.stringify({ error: "Payment required" }), {
    status: 402,
    headers: { "PAYMENT-REQUIRED": b64(terms) },
  });
}

function paidResponse(): Response {
  return new Response(JSON.stringify({ data: { ok: true } }), {
    status: 200,
    headers: {
      "PAYMENT-RESPONSE": b64({
        success: true,
        transaction: SETTLEMENT_TX,
        network: "eip155:8453",
        payer: TEST_ADDRESS,
      }),
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BlockchainIqClient", () => {
  it("passes free resources through without paying", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ hello: "world" }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    const res = await client.fetchResource("/api/x402/v1/sample");
    expect(res.data).toEqual({ hello: "world" });
    expect(res.payment).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pays a 402 quote with a verifiable EIP-3009 signature and returns the settlement tx", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(quoteResponse("10000"))
      .mockResolvedValueOnce(paidResponse());
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    const res = await client.fetchResource("/api/x402/v1/brief");

    expect(res.payment?.amountUsd).toBeCloseTo(0.01);
    expect(res.payment?.txHash).toBe(SETTLEMENT_TX);
    expect(res.payment?.payer).toBe(TEST_ADDRESS);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The retry must carry a PAYMENT-SIGNATURE whose EIP-3009 authorization
    // is genuinely signed by the paying wallet, for the quoted terms.
    const retryInit = fetchMock.mock.calls[1][1] as RequestInit;
    const header = (retryInit.headers as Record<string, string>)[
      "PAYMENT-SIGNATURE"
    ];
    const decoded = JSON.parse(Buffer.from(header, "base64").toString());
    expect(decoded.x402Version).toBe(2);
    expect(decoded.scheme).toBe("exact");
    expect(decoded.network).toBe("eip155:8453");
    const { authorization, signature } = decoded.payload;
    expect(authorization.from).toBe(TEST_ADDRESS);
    expect(authorization.to).toBe(PAY_TO);
    expect(authorization.value).toBe("10000");

    const recovered = await recoverTypedDataAddress({
      domain: {
        name: "USD Coin",
        version: "2",
        chainId: 8453,
        verifyingContract: USDC_BASE,
      },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: {
        from: authorization.from,
        to: authorization.to,
        value: BigInt(authorization.value),
        validAfter: BigInt(authorization.validAfter),
        validBefore: BigInt(authorization.validBefore),
        nonce: authorization.nonce,
      },
      signature,
    });
    expect(recovered).toBe(TEST_ADDRESS);
  });

  it("refuses a quote above the price cap before signing anything", async () => {
    const fetchMock = vi.fn().mockResolvedValue(quoteResponse("300000")); // $0.30
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({
      privateKey: TEST_KEY,
      maxPriceUsd: 0.25,
    });
    await expect(client.fetchResource("/api/x402/v1/brief")).rejects.toThrow(
      PriceCapExceededError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1); // never retried / never paid
  });

  it("throws a clear error when a 402 carries no PAYMENT-REQUIRED header", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 402 })),
    );
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(client.fetchResource("/api/x402/v1/brief")).rejects.toThrow(
      BlockchainIqError,
    );
  });

  it("surfaces non-402 HTTP errors with their status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("nope", { status: 503 })),
    );
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(client.fetchResource("/api/x402/v1/sample")).rejects.toThrow(
      /503/,
    );
  });

  it("throws when the PAYMENT-REQUIRED header is not valid base64 JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("{}", {
          status: 402,
          headers: { "PAYMENT-REQUIRED": "!!!not-base64!!!" },
        }),
      ),
    );
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(client.fetchResource("/api/x402/v1/brief")).rejects.toThrow(
      BlockchainIqError,
    );
  });

  it("throws when the PAYMENT-REQUIRED header decodes to non-JSON text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("{}", {
          status: 402,
          headers: {
            "PAYMENT-REQUIRED": Buffer.from("hello", "utf-8").toString("base64"),
          },
        }),
      ),
    );
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(client.fetchResource("/api/x402/v1/brief")).rejects.toThrow(
      BlockchainIqError,
    );
  });

  it("refuses a quote naming an asset other than Base USDC", async () => {
    const terms = {
      x402Version: 2,
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "10000",
          asset: "0x0000000000000000000000000000000000000001",
          payTo: PAY_TO,
          maxTimeoutSeconds: 300,
          extra: { name: "USD Coin", version: "2" },
        },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("{}", {
        status: 402,
        headers: { "PAYMENT-REQUIRED": b64(terms) },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(client.fetchResource("/api/x402/v1/brief")).rejects.toThrow(
      /not Base USDC/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1); // never paid
  });

  it("refuses to pay a foreign origin before any request is made", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(
      client.fetchResource("https://evil.example/api/x402/v1/brief"),
    ).rejects.toThrow(/foreign origin/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a NaN price cap in the constructor", () => {
    expect(
      () => new BlockchainIqClient({ privateKey: TEST_KEY, maxPriceUsd: NaN }),
    ).toThrow(BlockchainIqError);
  });

  it("refuses an astronomically large quote via exact integer comparison", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(quoteResponse("999999999999999999999999"));
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(client.fetchResource("/api/x402/v1/brief")).rejects.toThrow(
      PriceCapExceededError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws when the facilitator reports a failed settlement", async () => {
    const failed = new Response(JSON.stringify({ data: { ok: true } }), {
      status: 200,
      headers: {
        "PAYMENT-RESPONSE": b64({
          success: false,
          transaction: SETTLEMENT_TX,
          network: "eip155:8453",
          payer: TEST_ADDRESS,
        }),
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(quoteResponse("10000"))
      .mockResolvedValueOnce(failed);
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await expect(client.fetchResource("/api/x402/v1/brief")).rejects.toThrow(
      /failed settlement/,
    );
  });

  it("rejects a cleartext-HTTP baseUrl but allows loopback HTTP", () => {
    expect(
      () =>
        new BlockchainIqClient({
          privateKey: TEST_KEY,
          baseUrl: "http://api.example.com",
        }),
    ).toThrow(/HTTPS/);
    expect(
      () =>
        new BlockchainIqClient({
          privateKey: TEST_KEY,
          baseUrl: "http://localhost:8787",
        }),
    ).not.toThrow();
  });

  it("forbids redirects on both the quote and the signed request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(quoteResponse("10000"))
      .mockResolvedValueOnce(paidResponse());
    vi.stubGlobal("fetch", fetchMock);
    const client = new BlockchainIqClient({ privateKey: TEST_KEY });
    await client.fetchResource("/api/x402/v1/brief");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      expect((call[1] as RequestInit).redirect).toBe("error");
    }
  });
});

describe("buildPreTradeDigest", () => {
  const brief = {
    flagCount: 1,
    eventCount: 1,
    data: {
      asOf: "2026-12-02T00:00:00.000Z",
      coins: [
        { symbol: "btc", price: 97000, change24h: 2.5, change7d: -4, change30d: 10, marketCapRank: 1 },
        { symbol: "eth", price: 3400, change24h: -6.25, change7d: -12.5, change30d: -3, marketCapRank: 2 },
        { symbol: "sol", price: 210, change24h: 1, change7d: 3, change30d: 5, marketCapRank: 5 },
      ],
      events: [
        { date: "2026-12-03", time: "08:30", title: "CPI release", category: "Macro", importance: 3 },
        { date: "2026-12-02", time: "14:00", title: "Minor unlock", category: "Crypto", importance: 1 },
      ],
      flags: ["1 high-importance event in the next 48h: CPI release"],
    },
  };

  it("picks movers, merges events in order, and scores risk by the documented heuristic", () => {
    const d = buildPreTradeDigest(brief);
    expect(d.topGainer).toEqual({ symbol: "BTC", change24h: 2.5 });
    expect(d.topLoser).toEqual({ symbol: "ETH", change24h: -6.25 });
    expect(d.maxWeeklyMovePct).toBe(12.5);
    expect(d.upcomingEvents.map((e) => e.title)).toEqual([
      "Minor unlock",
      "CPI release",
    ]);
    // 20 base + 12 (1 flag) + 10 (one high-importance event) + 13 (12.5% weekly move, rounded) = 55
    expect(d.riskDial).toBe(55);
    expect(d.riskLabel).toBe("elevated");
    expect(d.flags).toHaveLength(1);
    const md = renderDigestMarkdown(d);
    expect(md).toContain("Risk dial: 55/100 (elevated)");
    expect(md).toContain("CPI release");
  });

  it("de-duplicates events and flags from extra payloads", () => {
    const extra = {
      data: {
        events: [
          { date: "2026-12-03", time: "08:30", title: "CPI release", category: "Macro", importance: 3 },
        ],
        flags: ["1 high-importance event in the next 48h: CPI release", "Extra flag"],
      },
    };
    const d = buildPreTradeDigest(brief, [extra]);
    expect(d.upcomingEvents).toHaveLength(2);
    expect(d.flags).toHaveLength(2);
  });
});

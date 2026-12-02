import { privateKeyToAccount } from "viem/accounts";

/**
 * Minimal x402 (v2, "exact" scheme) payment client for the Blockchain IQ API.
 *
 * Blockchain IQ sells crypto market data one HTTP call at a time: an unpaid
 * request returns HTTP 402 with a base64 `PAYMENT-REQUIRED` header quoting
 * the price. This client pays the quote in USDC on Base by signing an
 * EIP-3009 `transferWithAuthorization` and retrying with a
 * `PAYMENT-SIGNATURE` header. The payer never sends an on-chain transaction
 * and pays no gas — the seller's facilitator settles the authorization and
 * returns the settlement (including the transaction hash) in the
 * `PAYMENT-RESPONSE` header.
 *
 * Safety properties:
 *  - A hard per-call price cap: a quote above `maxPriceUsd` is refused
 *    before anything is signed. Amounts are compared as integers in
 *    atomic units, and the configured cap itself is validated.
 *  - Only the Base (eip155:8453) "exact" rail is accepted, and only for
 *    the canonical Base USDC contract — a quote naming any other asset
 *    is refused, so a hostile quote cannot redirect the signature to a
 *    different token.
 *  - Payments are only ever made to the configured API origin: a
 *    caller-supplied URL pointing anywhere else is refused.
 *  - The private key is read from configuration, never logged, and the
 *    signed authorization is bound to the exact amount, recipient, asset
 *    and validity window the server quoted.
 */

export const BIQ_BASE_URL = "https://www.blockchainiq.co";
export const BASE_NETWORK = "eip155:8453";
/** Canonical USDC contract on Base — the only asset this client will pay. */
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_DECIMALS = 6;
/** Client-side ceiling on a signed authorization's validity window. */
const MAX_TIMEOUT_SECONDS = 3600;

export interface PaymentRequirement {
  scheme: string;
  network: string;
  amount?: string;
  maxAmountRequired?: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: { name?: string; version?: string; [key: string]: unknown };
}

export interface PaymentTerms {
  x402Version?: number;
  accepts?: PaymentRequirement[];
}

export interface PaymentReceipt {
  /** On-chain settlement transaction hash, when the server reports one. */
  txHash?: string;
  /** Amount actually paid, in USD. */
  amountUsd: number;
  network: string;
  payer: string;
  payTo: string;
  asset: string;
}

export interface PaidResult<T = unknown> {
  data: T;
  /** Present only when a payment was made (free resources have none). */
  payment?: PaymentReceipt;
}

export class BlockchainIqError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "BlockchainIqError";
    this.status = status;
  }
}

export class PriceCapExceededError extends BlockchainIqError {
  readonly quotedUsd: number;
  readonly capUsd: number;
  constructor(quotedUsd: number, capUsd: number) {
    super(
      `Quoted price $${quotedUsd.toFixed(2)} exceeds the configured cap of ` +
        `$${capUsd.toFixed(2)}; refusing to sign a payment.`,
    );
    this.name = "PriceCapExceededError";
    this.quotedUsd = quotedUsd;
    this.capUsd = capUsd;
  }
}

// x402 v2 moves quotes, signatures and settlements as base64-encoded JSON
// inside HTTP headers (PAYMENT-REQUIRED / -SIGNATURE / -RESPONSE), so all
// three hops share this one codec.
function decodeB64Json(value: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(value, "base64").toString("utf-8"));
}

function encodeB64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf-8").toString("base64");
}

function randomNonce(): `0x${string}` {
  // The nonce is what makes an EIP-3009 authorization single-use: the
  // token contract rejects a second settlement with the same (payer,
  // nonce) pair. It must therefore be fresh CSPRNG output — never derived
  // from the amount, the path, or a counter a quote could predict.
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * Retry transient transport failures (a proxy closing the socket, a DNS
 * hiccup). HTTP statuses are never retried — in particular a 402 is a
 * payment quote, not an error to retry blindly.
 */
async function fetchWithRetry(
  input: string,
  init?: RequestInit,
  attempts = 3,
): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(input, init);
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw lastError;
}

export interface BlockchainIqClientOptions {
  /** Hex private key of a Base account holding USDC. Keep it in an env var. */
  privateKey: `0x${string}`;
  /** Refuse to pay for any single call priced above this. Default $0.25. */
  maxPriceUsd?: number;
  /** API origin. Default https://www.blockchainiq.co */
  baseUrl?: string;
  /**
   * Trusted override for the Base USDC contract address. Quotes naming any
   * other asset are refused. Default: canonical Base USDC.
   */
  usdcAddress?: string;
}

export class BlockchainIqClient {
  private readonly account;
  private readonly maxPriceUsd: number;
  private readonly baseUrl: string;
  private readonly usdcAddress: string;

  constructor(options: BlockchainIqClientOptions) {
    if (!options.privateKey) {
      throw new BlockchainIqError(
        "A private key is required: pass the key of a Base account holding " +
          "a little USDC (e.g. from the EVM_PRIVATE_KEY environment variable).",
      );
    }
    if (
      options.maxPriceUsd !== undefined &&
      (!Number.isFinite(options.maxPriceUsd) ||
        options.maxPriceUsd < 0 ||
        options.maxPriceUsd > 1_000_000)
    ) {
      throw new BlockchainIqError(
        "maxPriceUsd must be a finite number between 0 and 1,000,000; a " +
          "NaN, negative or extreme cap would break the price guard's " +
          "exact integer arithmetic.",
      );
    }
    this.account = privateKeyToAccount(options.privateKey);
    this.maxPriceUsd = options.maxPriceUsd ?? 0.25;
    this.baseUrl = (options.baseUrl ?? BIQ_BASE_URL).replace(/\/$/, "");
    // A payment signature is a bearer-like authorization: never send it
    // over cleartext HTTP to a remote host. Loopback is exempt for local
    // development against a mock server.
    const base = new URL(this.baseUrl);
    const loopback = ["localhost", "127.0.0.1", "::1"].includes(base.hostname);
    if (base.protocol !== "https:" && !loopback) {
      throw new BlockchainIqError(
        `baseUrl must use HTTPS (got ${base.protocol}//${base.host}); ` +
          "refusing to send payment signatures over cleartext HTTP.",
      );
    }
    this.usdcAddress = (options.usdcAddress ?? BASE_USDC).toLowerCase();
  }

  /** The paying wallet address. */
  get address(): string {
    return this.account.address;
  }

  /**
   * Fetch a Blockchain IQ catalogue resource, paying via x402 when the
   * resource is priced. `path` is a catalogue path such as
   * "/api/x402/v1/brief" (a full URL is also accepted).
   */
  async fetchResource<T = unknown>(path: string): Promise<PaidResult<T>> {
    const url = this.resolveUrl(path);
    // redirect: "error" on every request — a redirect could otherwise walk
    // the request (and, on the retry, the payment signature) to a foreign
    // origin that resolveUrl never approved.
    const first = await fetchWithRetry(url, { redirect: "error" });
    if (first.status !== 402) {
      if (!first.ok) {
        throw new BlockchainIqError(
          `Blockchain IQ request failed with HTTP ${first.status} for ${path}`,
          first.status,
        );
      }
      return { data: (await first.json()) as T };
    }

    const terms = this.paymentTerms(first);
    if (terms.x402Version !== undefined && terms.x402Version !== 2) {
      throw new BlockchainIqError(
        `Unsupported x402 version ${terms.x402Version}; this client ` +
          "speaks x402 v2 only.",
      );
    }
    if (!Array.isArray(terms.accepts)) {
      throw new BlockchainIqError(
        "402 quote carries no 'accepts' array; cannot pay.",
      );
    }
    const chosen = terms.accepts.find(
      (a) => a.network === BASE_NETWORK && a.scheme === "exact",
    );
    if (!chosen) {
      throw new BlockchainIqError(
        `No Base 'exact' payment option offered for ${path}: ` +
          JSON.stringify(terms.accepts ?? []),
      );
    }
    // Pin the asset: this client pays USDC on Base and nothing else. A
    // quote naming another token could otherwise solicit a signature for
    // an asset whose decimals and value the price cap does not describe.
    if ((chosen.asset ?? "").toLowerCase() !== this.usdcAddress) {
      throw new BlockchainIqError(
        `Quote for ${path} names asset ${chosen.asset}, not Base USDC ` +
          `(${BASE_USDC}); refusing to sign.`,
      );
    }

    const amountRaw = chosen.amount ?? chosen.maxAmountRequired;
    if (!amountRaw) {
      throw new BlockchainIqError(
        `Payment requirement for ${path} carries no amount.`,
      );
    }
    if (!/^\d+$/.test(amountRaw)) {
      throw new BlockchainIqError(
        `Payment requirement for ${path} carries a malformed amount: ` +
          JSON.stringify(amountRaw),
      );
    }
    // Compare in atomic units with exact integer arithmetic — no floats
    // anywhere near the cap decision.
    const amountAtomic = BigInt(amountRaw);
    const capAtomic = BigInt(
      Math.floor(this.maxPriceUsd * 10 ** USDC_DECIMALS),
    );
    if (amountAtomic > capAtomic) {
      throw new PriceCapExceededError(
        Number(amountAtomic) / 10 ** USDC_DECIMALS,
        this.maxPriceUsd,
      );
    }
    const amountUsd = Number(amountAtomic) / 10 ** USDC_DECIMALS;

    const header = await this.buildPaymentHeader(terms, chosen, amountRaw);
    // Single attempt: the authorization's nonce is single-use, so blindly
    // retrying a signed request whose response was lost in transport could
    // re-present an already-settled authorization. Surface the failure
    // instead and let the caller decide.
    const paid = await fetchWithRetry(
      url,
      { headers: { "PAYMENT-SIGNATURE": header }, redirect: "error" },
      1,
    );
    if (!paid.ok) {
      throw new BlockchainIqError(
        `Paid Blockchain IQ request failed with HTTP ${paid.status} for ${path}`,
        paid.status,
      );
    }
    const data = (await paid.json()) as T;
    const receipt: PaymentReceipt = {
      amountUsd,
      network: BASE_NETWORK,
      payer: this.account.address,
      payTo: chosen.payTo,
      asset: chosen.asset,
    };
    const rawSettlement = paid.headers.get("PAYMENT-RESPONSE");
    if (rawSettlement) {
      try {
        const settlement = decodeB64Json(rawSettlement) as {
          success?: boolean;
          transaction?: string;
          txHash?: string;
          network?: string;
          payer?: string;
        };
        if (settlement.success === false) {
          throw new BlockchainIqError(
            `The facilitator reported a failed settlement for ${path}; ` +
              "the payment did not complete.",
          );
        }
        // Only surface a settlement hash that is well-formed and consistent
        // with this payment (same network, same payer) — never echo back
        // arbitrary text as a "transaction hash".
        const tx = settlement.transaction ?? settlement.txHash;
        const networkOk =
          !settlement.network || settlement.network === BASE_NETWORK;
        const payerOk =
          !settlement.payer ||
          settlement.payer.toLowerCase() ===
            this.account.address.toLowerCase();
        if (tx && /^0x[0-9a-fA-F]{64}$/.test(tx) && networkOk && payerOk) {
          receipt.txHash = tx;
        }
      } catch (error) {
        if (error instanceof BlockchainIqError) throw error;
        // Settlement header was not base64 JSON; the payment still succeeded.
      }
    }
    return { data, payment: receipt };
  }

  /**
   * Resolve a catalogue path against the configured API origin. A full URL
   * is accepted only when its origin is exactly the configured one — a
   * payment signature must never be solicited by, or sent to, a foreign
   * origin chosen by a caller (or by a model's tool input).
   */
  private resolveUrl(path: string): string {
    if (!path.startsWith("http")) {
      if (path.startsWith("//")) {
        throw new BlockchainIqError(
          `Refusing protocol-relative URL: ${path}`,
        );
      }
      return `${this.baseUrl}${path}`;
    }
    let parsed: URL;
    try {
      parsed = new URL(path);
    } catch {
      throw new BlockchainIqError(`Invalid URL: ${path}`);
    }
    if (parsed.origin !== new URL(this.baseUrl).origin) {
      throw new BlockchainIqError(
        `Refusing to pay a foreign origin (${parsed.origin}); payments ` +
          `are only made to ${this.baseUrl}.`,
      );
    }
    return path;
  }

  private paymentTerms(resp: Response): PaymentTerms {
    const raw = resp.headers.get("PAYMENT-REQUIRED");
    if (!raw) {
      throw new BlockchainIqError(
        "402 response carried no PAYMENT-REQUIRED header; cannot pay.",
        402,
      );
    }
    try {
      return decodeB64Json(raw) as PaymentTerms;
    } catch {
      throw new BlockchainIqError(
        "402 PAYMENT-REQUIRED header was not valid base64 JSON; cannot pay.",
        402,
      );
    }
  }

  private async buildPaymentHeader(
    terms: PaymentTerms,
    chosen: PaymentRequirement,
    amountRaw: string,
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    // Respect the validity window the server quoted — never sign for
    // longer than asked — and clamp it to a client-side maximum so a
    // quote cannot solicit a long-lived authorization.
    const quotedTimeout = chosen.maxTimeoutSeconds ?? 300;
    if (!Number.isFinite(quotedTimeout) || quotedTimeout <= 0) {
      throw new BlockchainIqError(
        "Quote carries an invalid maxTimeoutSeconds; refusing to sign.",
      );
    }
    const timeoutSeconds = Math.min(
      Math.floor(quotedTimeout),
      MAX_TIMEOUT_SECONDS,
    );
    if (timeoutSeconds < 1) {
      throw new BlockchainIqError(
        "Quote's maxTimeoutSeconds rounds down to zero; refusing to sign " +
          "an already-expired authorization.",
      );
    }
    const authorization = {
      from: this.account.address,
      to: chosen.payTo as `0x${string}`,
      value: amountRaw,
      // validAfter is backdated 60s to absorb clock skew between this
      // machine and the facilitator; without it a slightly-fast payer
      // clock would sign authorizations that are not yet valid.
      validAfter: String(now - 60),
      validBefore: String(now + timeoutSeconds),
      nonce: randomNonce(),
    };
    const signature = await this.account.signTypedData({
      domain: {
        name: chosen.extra?.name ?? "USD Coin",
        version: chosen.extra?.version ?? "2",
        chainId: 8453,
        verifyingContract: chosen.asset as `0x${string}`,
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
        from: authorization.from as `0x${string}`,
        to: authorization.to,
        value: BigInt(amountRaw),
        validAfter: BigInt(authorization.validAfter),
        validBefore: BigInt(authorization.validBefore),
        nonce: authorization.nonce,
      },
    });
    // x402 v2: echo the accepted requirement back in `accepted`.
    return encodeB64Json({
      x402Version: terms.x402Version ?? 2,
      scheme: "exact",
      network: BASE_NETWORK,
      accepted: chosen,
      payload: { signature, authorization },
    });
  }
}

/** Convenience factory mirroring the class constructor. */
export function createBlockchainIqClient(
  options: BlockchainIqClientOptions,
): BlockchainIqClient {
  return new BlockchainIqClient(options);
}

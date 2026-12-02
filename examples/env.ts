import { readFileSync, existsSync } from "node:fs";

/** Minimal .env loader (KEY=VALUE lines) so the examples need no dependency. */
export function loadDotEnv(path = ".env"): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

export function requirePrivateKey(): `0x${string}` {
  const key = process.env.EVM_PRIVATE_KEY;
  if (!key || !key.startsWith("0x") || key.includes("your_private_key")) {
    console.error(
      "Set EVM_PRIVATE_KEY in .env to the key of a Base account holding a " +
        "little USDC (see .env.example). Use a fresh, low-balance wallet.",
    );
    process.exit(1);
  }
  return key as `0x${string}`;
}

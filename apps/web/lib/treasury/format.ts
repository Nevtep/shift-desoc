import { formatUnits } from "viem";

export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/** Human amount; with unknown decimals the raw base units are shown (never guessed). */
export function formatAmount(amount: bigint, decimals: number | null, symbol: string | null): string {
  const value = decimals === null ? amount.toString() : formatUnits(amount, decimals);
  return symbol ? `${value} ${symbol}` : value;
}

export function formatTimestamp(seconds: number, locale: "es" | "en"): string {
  return new Date(seconds * 1000).toLocaleString(locale === "es" ? "es-AR" : "en-US", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }) + " UTC";
}

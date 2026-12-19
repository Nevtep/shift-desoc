import { zeroAddress } from "viem";

/** `GET /communities/:id/marketplace/currencies` row (SHI-331). */
export type MarketplaceCurrencyDto = {
  id: string;
  communityId: number;
  currency: string;
  status: "pending" | "accepted" | "removed" | "rejected";
  /** InvestorApproval objection key while pending. */
  objectionKey: string | null;
  /** Unix seconds the investor objection window ends. */
  objectionEndsAt: string | null;
  updatedAt: string;
  /** A majority of one owed cohort objected: the currency cannot be accepted. */
  blocked: boolean;
};

export type MarketplaceCurrenciesDto = {
  communityId: number;
  investmentCurrency: string | null;
  /** The investment currency first, then every accepted one. */
  accepted: string[];
  currencies: MarketplaceCurrencyDto[];
};

export type SelectOption = { value: string; label: string };

/**
 * Currencies an offer can be priced in: the zero address (the investment currency, the default and the only one
 * cohorts earn from) and every other accepted currency.
 */
export function offerCurrencyOptions(dto: MarketplaceCurrenciesDto | null, investmentLabel: string): SelectOption[] {
  const investment = dto?.investmentCurrency?.toLowerCase() ?? null;
  const first = { value: zeroAddress, label: investment ? `${investmentLabel} (${investment})` : investmentLabel };
  const others = (dto?.accepted ?? []).map((c) => c.toLowerCase()).filter((c) => c !== investment && c !== zeroAddress);
  return [first, ...[...new Set(others)].map((c) => ({ value: c, label: c }))];
}

/** Projects an offer can count for: 0 (the whole community) and each ProjectFactory project. */
export function offerProjectOptions(projects: Array<{ projectId: string; cid: string }>, wholeLabel: string): SelectOption[] {
  return [{ value: "0", label: wholeLabel }, ...projects.map((p) => ({ value: p.projectId, label: `#${p.projectId} ${p.cid}` }))];
}

export type CurrencyState = "accepted" | "removed" | "rejected" | "objection-open" | "blocked" | "ready";

/**
 * Where a currency stands. `ready` and `blocked` both mean anyone can call `Marketplace.acceptCurrency`: it accepts a
 * ready currency and closes a blocked one as rejected. `now` in seconds.
 */
export function currencyState(row: Pick<MarketplaceCurrencyDto, "status" | "objectionEndsAt" | "blocked">, now: number): CurrencyState {
  if (row.status !== "pending") return row.status;
  if (row.objectionEndsAt !== null && BigInt(now) <= BigInt(row.objectionEndsAt)) return "objection-open";
  return row.blocked ? "blocked" : "ready";
}

/** Label of an offer's currency: the zero address is the investment currency. */
export function isInvestmentCurrency(currency: string | null | undefined): boolean {
  return !currency || currency.toLowerCase() === zeroAddress;
}

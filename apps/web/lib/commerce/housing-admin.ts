const BPS = 10_000n;

/** cancellationPolicyBps is a refund percentage in bps (0 = use the default tiers). */
export function validateCancellationBps(bps: bigint): boolean {
  return bps >= 0n && bps <= BPS;
}

/**
 * Marketplace.createOffer args for a HOUSING unit: kind 1; HousingManager.quote ignores basePrice (the unit's
 * own nightly price is used); no payment-token fields: the community token is the only payment token.
 */
export function buildHousingOfferArgs(input: { housing: `0x${string}`; unitId: bigint; operator: `0x${string}`; metadataURI: string }) {
  return [1, input.housing, input.unitId, 0n, 0n, input.operator, input.metadataURI] as const;
}

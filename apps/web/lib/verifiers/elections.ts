export type SetUpdateDto = {
  id: string;
  verifierCount: string | null;
  totalPower: string | null;
  reasonCid: string | null;
  txHash: string;
  blockNumber: string;
  occurredAt: string;
  current: boolean;
  countDelta: number | null;
};

/** One line per `VerifierSetUpdated`: size, power and how the set changed against the previous one. */
export function describeSetUpdate(update: SetUpdateDto): string {
  const count = update.verifierCount ?? "?";
  const parts = [`${count} ${count === "1" ? "verifier" : "verifiers"}`, `total power ${update.totalPower ?? "?"}`];
  if (update.current && update.countDelta !== null) {
    parts.push(update.countDelta === 0 ? "no change in size" : `${update.countDelta > 0 ? "+" : ""}${update.countDelta} vs previous set`);
  }
  return parts.join(" · ");
}

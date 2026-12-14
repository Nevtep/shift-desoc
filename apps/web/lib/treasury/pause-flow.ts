export class PauseRevertedError extends Error {
  constructor() {
    super("The pause transaction reverted");
    this.name = "PauseRevertedError";
  }
}

/**
 * `guard.pause()` is only reported as done once its receipt is confirmed; the treasury-custody query is refreshed afterwards
 * (also after a revert, because the chain, not the click, is the source of truth for the pause state).
 */
export async function runPause(deps: {
  write: () => Promise<`0x${string}`>;
  waitForReceipt: (hash: `0x${string}`) => Promise<{ status: "success" | "reverted" }>;
  onConfirmed: () => Promise<unknown> | void;
}): Promise<`0x${string}`> {
  const hash = await deps.write();
  const receipt = await deps.waitForReceipt(hash);
  await deps.onConfirmed();
  if (receipt.status !== "success") throw new PauseRevertedError();
  return hash;
}

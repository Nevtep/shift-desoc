export type SubmitEligibility =
  | { ok: true }
  | { ok: false; reason: "cooldown"; until: bigint }
  | { ok: false; reason: "concurrent"; active: bigint; max: bigint };

/** Same checks and order as `Engagements.submit`: cooldown first, then max concurrent. */
export function evaluateSubmitEligibility(params: {
  nextAllowed: bigint;
  nowSec: bigint;
  active: bigint;
  maxConcurrent: bigint;
}): SubmitEligibility {
  const { nextAllowed, nowSec, active, maxConcurrent } = params;
  if (nowSec < nextAllowed) return { ok: false, reason: "cooldown", until: nextAllowed };
  if (active >= maxConcurrent) return { ok: false, reason: "concurrent", active, max: maxConcurrent };
  return { ok: true };
}

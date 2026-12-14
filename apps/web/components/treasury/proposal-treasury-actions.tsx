"use client";

import { useMemo } from "react";
import { useChainId } from "wagmi";
import type { Address, Hex } from "viem";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useTreasury } from "../../hooks/useTreasury";
import { useTreasuryCustody } from "../../hooks/useTreasuryCustody";
import type { AppLocale } from "../../lib/i18n";
import { decodeTreasuryAction, type DecodeContext } from "../../lib/treasury/decode";
import { deriveIndexedWindowState, type WindowState } from "../../lib/treasury/limits";
import { DecodedTreasuryActions } from "./decoded-treasury-actions";

type Action = { target: Address; data: Hex };

const eq = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * SHI-248 S8: mounts the decoded treasury actions in the proposal detail, only when an action targets the community
 * Safe, treasury adapter or guard. Missing context (modules unreadable, no treasury) renders nothing.
 */
export function ProposalTreasuryActions({
  communityId,
  actions,
  executedHref = null,
  locale,
}: {
  communityId: number;
  actions: ReadonlyArray<Action>;
  executedHref?: string | null;
  locale?: AppLocale;
}) {
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: true });
  const summary = useTreasury(communityId).data;
  const safe = modules?.treasuryVault;
  const adapter = modules?.treasuryAdapter;
  const indexerGuard = summary?.policyGuard ?? null;
  // The on-chain read is only needed when the indexer does not know the guard.
  const custody = useTreasuryCustody({ safe: indexerGuard ? undefined : safe, adapter: indexerGuard ? undefined : adapter }).data;
  const guard = (indexerGuard ?? custody?.policyGuard ?? null) as Address | null;

  const ctx: DecodeContext | null = useMemo(
    () => (safe && adapter ? { safe, adapter, guard, communityToken: modules?.communityToken ?? null } : null),
    [safe, adapter, guard, modules?.communityToken]
  );

  const touchesTreasury = useMemo(
    () => (ctx ? actions.some((a) => eq(a.target, ctx.safe) || eq(a.target, ctx.adapter) || eq(a.target, ctx.guard)) : false),
    [actions, ctx]
  );

  // Window usage for the first spend's token (carried with it so only that token's outflows are projected). An inactive
  // window is off whatever usage the indexer kept; limits off or unknown means no projection.
  const windowInfo: { token: Address; state: WindowState } | null = useMemo(() => {
    if (!ctx || !touchesTreasury || !Array.isArray(summary?.limits)) return null;
    for (const action of actions) {
      const decoded = decodeTreasuryAction(action, ctx);
      if (decoded.kind !== "pay") continue;
      const usage = summary.limits.find((u) => eq(u.token, decoded.token));
      if (!usage || !usage.windowActive) return null;
      const state = deriveIndexedWindowState(usage.windowSpent, usage.windowCap);
      return state.kind === "active" ? { token: decoded.token, state } : null;
    }
    return null;
  }, [actions, ctx, summary?.limits, touchesTreasury]);

  if (!ctx || !touchesTreasury) return null;
  return <DecodedTreasuryActions actions={actions} ctx={ctx} window={windowInfo?.state ?? null} windowToken={windowInfo?.token ?? null} executedHref={executedHref} locale={locale} />;
}

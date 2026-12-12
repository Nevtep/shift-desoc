"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useChainId } from "wagmi";

import communityTokenArtifact from "../../abis/CommunityToken.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityTokenData } from "../../hooks/useCommunityTokenData";
import { useCommunityTokenState } from "../../hooks/useCommunityTokenState";
import { backingModeLabel } from "../../lib/economy/community-token";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { getTokenI18n } from "../../lib/i18n-economy-token";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const TOKEN_ABI = communityTokenArtifact.abi as Abi;

export function CommunityTokenPanel({ communityId }: { communityId: number }) {
  const t = getTokenI18n();
  const c = getEconomyI18n().common;
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { data, isLoading, isError, refetch } = useCommunityTokenData(communityId);
  const [tick, setTick] = useState(0);
  const state = useCommunityTokenState(modules?.communityToken, tick);
  const mode = backingModeLabel(state?.backingMode);
  const backed = mode === "single-asset";

  const labelsFor = (title: string): ModuleCallFormLabels => ({
    title,
    submitDirect: t.submit,
    submitGovernance: t.submitGov,
    authorityVerified: c.authorityVerified,
    authorityGovernance: c.authorityGovernance,
    authorityChecking: c.authorityChecking,
    walletDisconnected: c.walletDisconnected,
    moduleMissing: c.moduleMissing,
    success: c.success,
    draftSaved: c.draftSaved,
    draftFailed: c.draftFailed,
    governanceLink: c.governanceLink,
    manualProposal: t.manualProposal,
  });
  const common = {
    communityId,
    target: modules?.communityToken,
    accessManager: modules?.accessManager,
    abi: TOKEN_ABI,
    onSuccess: () => {
      void refetch();
      setTick((n) => n + 1);
    },
  };
  const modeText = mode === "unbacked" ? t.unbacked : mode === "single-asset" ? t.singleAsset : t.unknown;

  return (
    <div className="space-y-6">
      <section className="card-tight space-y-1 text-sm" data-testid="token-state">
        <p>
          <strong>{t.mode}:</strong> <span data-testid="token-mode">{modeText}</span>
        </p>
        {state ? (
          <>
            <p>
              {t.supply}: {String(state.totalSupply)} / {t.maxSupply}: {String(state.maxSupply)}
            </p>
            <p>
              {t.paused}: {state.paused ? t.yes : t.no} · {t.treasury}: {state.treasury}
            </p>
          </>
        ) : null}
      </section>

      {isLoading ? <p>{c.loading}</p> : null}
      {isError ? <p role="alert">{c.indexerError}</p> : null}
      {data ? (
        <>
          <section className="card-tight text-sm">
            <h3 className="font-semibold">{t.summary}</h3>
            <p>
              {t.minted}: {data.summary.mintedTokens} · {t.redeemed}: {data.summary.redeemedTokens} · {t.fees}: {data.summary.fees}
            </p>
            <p>
              {t.deposited}: {data.summary.treasuryDeposited} · {t.withdrawn}: {data.summary.treasuryWithdrawn}
            </p>
          </section>
          <section className="card-tight text-sm">
            <h3 className="font-semibold">{t.events}</h3>
            {data.events.length === 0 ? <p>{c.empty}</p> : null}
            <ul>
              {data.events.map((e) => (
                <li key={e.id}>
                  {e.kind} · {e.account ?? "—"} · {e.a}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <ModuleCallForm {...common} functionName="pause" labels={labelsFor(t.pause)} fields={[]} buildArgs={() => []} summary={() => t.pause} />
      <ModuleCallForm {...common} functionName="unpause" labels={labelsFor(t.unpause)} fields={[]} buildArgs={() => []} summary={() => t.unpause} />
      <ModuleCallForm {...common} functionName="mintTo" labels={labelsFor(t.mintTo)}
        fields={[{ name: "to", label: t.to, kind: "address" }, { name: "amount", label: t.amount, kind: "uint" }]}
        buildArgs={(v) => [v.to, v.amount]} summary={(v) => `${t.mintTo}: ${String(v.amount)} → ${String(v.to)}`} />
      <ModuleCallForm {...common} functionName="setTreasury" labels={labelsFor(t.setTreasury)}
        fields={[{ name: "treasury", label: t.address, kind: "address" }]}
        buildArgs={(v) => [v.treasury]} summary={(v) => `${t.setTreasury}: ${String(v.treasury)}`} />
      <ModuleCallForm {...common} functionName="setMaxSupply" labels={labelsFor(t.setMaxSupply)}
        fields={[{ name: "max", label: t.amount, kind: "uint" }]}
        buildArgs={(v) => [v.max]} summary={(v) => `${t.setMaxSupply}: ${String(v.max)}`} />
      {backed ? (
        <ModuleCallForm {...common} functionName="withdrawFromTreasury" labels={labelsFor(t.withdraw)}
          fields={[{ name: "recipient", label: t.to, kind: "address" }, { name: "amount", label: t.amount, kind: "uint" }, { name: "reason", label: t.reason, kind: "text" }]}
          buildArgs={(v) => [v.recipient, v.amount, v.reason]} summary={(v) => `${t.withdraw}: ${String(v.amount)} → ${String(v.recipient)}`} />
      ) : state ? (
        <p className="text-sm" data-testid="backed-only-note">{t.backedOnlyNote}</p>
      ) : null}
    </div>
  );
}

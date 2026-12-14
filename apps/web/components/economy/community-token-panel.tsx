"use client";

import { useState } from "react";
import { formatUnits, type Abi } from "viem";
import { useChainId } from "wagmi";

import communityTokenArtifact from "../../abis/CommunityToken.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityTokenData, useCommunityTokenOnchain } from "../../hooks/useCommunityTokenData";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";

const TOKEN_ABI = communityTokenArtifact.abi as Abi;

export function CommunityTokenPanel({ communityId }: { communityId: number }) {
  const e = getEconomyI18n();
  const t = e.token;
  const c = e.common;
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { data, isLoading, isError, refetch } = useCommunityTokenData(communityId);
  const [tick, setTick] = useState(0);
  const { state, status } = useCommunityTokenOnchain(modules?.communityToken, tick);
  // Amounts use the token's own on-chain decimals (equal to the backing token's), never a hard-coded 6/18.
  const fmt = (v: bigint) => (state?.decimals == null ? v.toString() : formatUnits(v, state.decimals));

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
    targetId: "communityToken" as const,
    target: modules?.communityToken,
    accessManager: modules?.accessManager,
    abi: TOKEN_ABI,
    onSuccess: () => {
      void refetch();
      setTick((n) => n + 1);
    },
  };

  return (
    <div className="space-y-6">
      <section className="card-tight space-y-1 text-sm" data-testid="token-state">
        <p data-testid="token-backed">
          <strong>{t.backed}</strong>
        </p>
        {status === "loading" && !state ? <p role="status">{c.loading}</p> : null}
        {status === "error" ? <p role="alert">{t.unavailable}</p> : null}
        {state ? (
          <>
            <p data-testid="token-decimals">
              {t.decimals}: {state.decimals ?? t.unavailable}
            </p>
            <p data-testid="token-supply">
              {t.supply}: {fmt(state.totalSupply)} {state.symbol} / {t.maxSupply}: {fmt(state.maxSupply)}
            </p>
            <p data-testid="token-reserve">
              {t.reserve}: {fmt(state.reserve)}
            </p>
            <p data-testid="token-paused">
              {t.paused}: {state.paused ? t.yes : t.no}
              {state.paused ? ` · ${t.pausedReason}` : ""}
            </p>
            <p>
              {t.treasury}: {state.treasury}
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
          </section>
          <section className="card-tight text-sm">
            <h3 className="font-semibold">{t.events}</h3>
            {data.events.length === 0 ? <p>{c.empty}</p> : null}
            <ul>
              {data.events.map((ev) => (
                <li key={ev.id}>
                  {ev.kind} · {ev.account ?? "—"} · {ev.a}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <ModuleCallForm {...common} functionName="pause" labels={labelsFor(t.pause)} fields={[]} buildArgs={() => []} summary={() => t.pause} />
      <ModuleCallForm {...common} functionName="unpause" labels={labelsFor(t.unpause)} fields={[]} buildArgs={() => []} summary={() => t.unpause} />
      <ModuleCallForm {...common} functionName="mintTo" labels={labelsFor(t.mintTo)}
        fields={[{ name: "to", label: t.to, kind: "address" }, { name: "amount", label: t.amount, kind: "uint", help: t.mintToHelp }]}
        buildArgs={(v) => [v.to, v.amount]} summary={(v) => `${t.mintTo}: ${String(v.amount)} → ${String(v.to)}`} />
      <ModuleCallForm {...common} functionName="setTreasury" labels={labelsFor(t.setTreasury)}
        fields={[{ name: "treasury", label: t.address, kind: "address" }]}
        buildArgs={(v) => [v.treasury]} summary={(v) => `${t.setTreasury}: ${String(v.treasury)}`} />
      <ModuleCallForm {...common} functionName="setMaxSupply" labels={labelsFor(t.setMaxSupply)}
        fields={[{ name: "max", label: t.amount, kind: "uint" }]}
        buildArgs={(v) => [v.max]} summary={(v) => `${t.setMaxSupply}: ${String(v.max)}`} />
    </div>
  );
}

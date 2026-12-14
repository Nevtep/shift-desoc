"use client";

import { useEffect, useMemo, useState } from "react";
import type { Address, Hex } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useTreasuryCustody } from "../../hooks/useTreasuryCustody";
import { useTreasuryBackingToken } from "../../hooks/useTreasuryBackingToken";
import { useTreasuryPause } from "../../hooks/useTreasuryPause";
import { useTreasuryEmergencyAuthority } from "../../hooks/useTreasuryEmergencyAuthority";
import { persistModuleCallDraft } from "../../lib/admin/module-call";
import { getClientLocale, type AppLocale } from "../../lib/i18n";
import { createPreflightChain, createSafeWrapReader, readAdminOpStatus, readWindowSeconds, type ReadClient } from "../../lib/treasury/chain-readers";
import { persistGuardCallDraft, persistSpendDraft } from "../../lib/treasury/draft";
import type { AdminOpStatus } from "../../lib/treasury/emergency";
import { createTokenMetaReader } from "../../lib/treasury/token-meta";
import { EmergencyPanel } from "./emergency-panel";
import { SpendBuilder } from "./spend-builder";

const isAddress = (v?: string | null): v is Address => !!v && /^0x[0-9a-fA-F]{40}$/.test(v) && !/^0x0{40}$/i.test(v);

/** Wires the spend builder and the emergency panel to the chain; both stay pure/injectable underneath. */
export function TreasurySpendSection({ communityId, locale }: { communityId: number; locale?: AppLocale }) {
  const loc = locale ?? getClientLocale();
  const chainId = useChainId();
  const account = useAccount();
  const publicClient = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const safe = isAddress(modules?.treasuryVault) ? modules?.treasuryVault : undefined;
  const adapter = isAddress(modules?.treasuryAdapter) ? modules?.treasuryAdapter : undefined;
  const custody = useTreasuryCustody({ safe, adapter });
  const guard = isAddress(custody.data?.policyGuard) ? (custody.data?.policyGuard as Address) : null;
  const paramController = isAddress(modules?.paramController) ? modules?.paramController : null;

  const client = publicClient as unknown as ReadClient | undefined;
  const timelock = isAddress(modules?.timelock) ? modules?.timelock : undefined;
  const reader = useMemo(() => (safe && timelock ? createSafeWrapReader({ safe, timelock }) : null), [safe, timelock]);
  const chain = useMemo(() => (client && adapter && guard ? createPreflightChain(client, adapter, guard) : null), [client, adapter, guard]);

  const communityToken = isAddress(modules?.communityToken) ? modules?.communityToken : undefined;
  const tokenMeta = useMemo(() => (client ? createTokenMetaReader(client) : undefined), [client]);
  const usdc = useTreasuryBackingToken(communityToken);
  const pauseTreasury = useTreasuryPause(guard);

  const [windowSeconds, setWindowSeconds] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!client || !guard || !paramController) return;
    void readWindowSeconds(client, { guard, paramController, communityId }).then((v) => !cancelled && setWindowSeconds(v));
    return () => {
      cancelled = true;
    };
  }, [client, guard, paramController, communityId]);

  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  const authority = useTreasuryEmergencyAuthority({ accessManager: isAddress(modules?.accessManager) ? modules?.accessManager : undefined, guard: guard ?? undefined });

  const [opHash, setOpHash] = useState<string | null>(null);
  const [adminOp, setAdminOp] = useState<{ hash: string; status: AdminOpStatus } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!client || !guard || !opHash) {
      setAdminOp(null);
      return;
    }
    void readAdminOpStatus(client, guard, opHash as Hex, Math.floor(Date.now() / 1000)).then((status) => !cancelled && setAdminOp(status ? { hash: opHash, status } : null));
    return () => {
      cancelled = true;
    };
  }, [client, guard, opHash]);

  const facts = custody.data;
  return (
    <div className="space-y-6">
      {safe && adapter ? (
        <SpendBuilder
          communityId={communityId}
          locale={loc}
          context={{
            safe,
            adapter,
            communityToken: communityToken ?? null,
            router: isAddress(modules?.revenueRouter) ? modules?.revenueRouter : null,
            usdc,
            tokenMeta,
          }}
          reader={reader}
          chain={chain}
          canCreate={account.status === "connected" ? { allowed: true, reason: null } : { allowed: false, reason: "noWallet" }}
          now={now}
          windowSeconds={windowSeconds}
          persist={(id, actions) => persistSpendDraft(id, actions)}
          composerHref={`/communities/${communityId}/governance/proposals/new?template=treasury_spend`}
        />
      ) : null}
      {facts && guard ? (
        <EmergencyPanel
          communityId={communityId}
          locale={loc}
          authority={authority}
          pause={{ paused: facts.paused, pausedUntil: facts.pausedUntil, repauseAvailableAt: facts.repauseAvailableAt }}
          now={now}
          guard={guard}
          adapter={adapter ?? null}
          paramController={paramController}
          adminOp={adminOp}
          onHashChange={setOpHash}
          onPause={pauseTreasury}
          persist={{
            guardCall: (call) => persistGuardCallDraft(communityId, call),
            moduleCall: (draft) => persistModuleCallDraft(communityId, draft),
          }}
          guardiansHref={`/communities/${communityId}/governance/roles`}
        />
      ) : null}
    </div>
  );
}

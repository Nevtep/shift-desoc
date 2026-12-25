"use client";

import { useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { useWriteContract } from "../../../../hooks/useWriteContract";
import { ValuableActionAdminPanel } from "../../../../components/valuable-actions/valuable-action-admin-panel";
import { ValuableActionDetail } from "../../../../components/valuable-actions/valuable-action-detail";
import { getChainName, getDefaultChainId } from "../../../../lib/chains/registry";
import { getEngagementsUiI18n } from "../../../../lib/i18n-engagements-ui";
import { ValuableActionPendingList } from "../../../../components/valuable-actions/valuable-action-pending-list";
import { ValuableActionList } from "../../../../components/valuable-actions/valuable-action-list";
import { ValuableActionReadinessBanner } from "../../../../components/valuable-actions/valuable-action-readiness-banner";
import { useValuableActionBoundary } from "../../../../hooks/useValuableActionBoundary";
import { useValuableActionCatalog } from "../../../../hooks/useValuableActionCatalog";
import { COMMUNITY_MODULE_ABIS, useCommunityModules } from "../../../../hooks/useCommunityModules";
import { useValuableActionPending } from "../../../../hooks/useValuableActionPending";
import { useValuableActionReadiness } from "../../../../hooks/useValuableActionReadiness";

export default function CommunityValuableActionsPage() {
  const t = getEngagementsUiI18n().valuableActions;
  const [selectedActionId, setSelectedActionId] = useState<number | null>(null);
  const params = useParams<{ id: string }>();
  const account = useAccount();
  const communityId = useMemo(() => {
    const parsed = Number(params?.id ?? 0);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [params?.id]);

  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [pendingError, setPendingError] = useState<string | null>(null);

  const catalog = useValuableActionCatalog(communityId);
  const pending = useValuableActionPending(communityId, catalog.items);
  const readiness = useValuableActionReadiness(communityId);

  const selectedAction = useMemo(
    () => catalog.items.find((item) => item.actionId === selectedActionId) ?? null,
    [catalog.items, selectedActionId]
  );

  const boundary = useValuableActionBoundary({
    activeCommunityId: communityId,
    payloadCommunityId: selectedAction?.communityId ?? communityId,
    actionId: selectedAction?.actionId ?? 0,
    resolvedActionCommunityId: selectedAction?.communityId,
  });

  async function handleCancelPending(actionId: number) {
    const registry = modules?.valuableActionRegistry;
    if (!registry || !publicClient) return;
    setCancellingId(actionId);
    setPendingStatus(null);
    setPendingError(null);
    try {
      const request = {
        address: registry,
        abi: COMMUNITY_MODULE_ABIS.valuableActionRegistry,
        functionName: "cancelPendingValuableAction",
        args: [BigInt(actionId)],
      } as const;
      await publicClient.simulateContract({ ...request, account: account.address } as never);
      const hash = await writeContractAsync(request as never);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      // A mined-but-reverted cancellation resolves the wait: it is a failure, never "cancelled on-chain".
      if (receipt.status === "reverted") throw new Error(t.pending.cancelFailed);
      setPendingStatus(t.pending.cancelledOnChain(actionId));
      await pending.refetch();
    } catch {
      setPendingError(t.pending.cancelFailed);
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t.pageTitle}</h1>
        <p className="text-xs text-muted-foreground">{t.pageSubtitle(communityId, getChainName(getDefaultChainId()))}</p>
      </header>
      <ValuableActionReadinessBanner readiness={readiness.readiness} />
      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        <ValuableActionList
          communityId={communityId}
          actions={catalog.items}
          readinessStatus={readiness.readiness.status}
          onSelect={setSelectedActionId}
        />
        <ValuableActionDetail communityId={communityId} action={selectedAction} />
      </div>
      <ValuableActionPendingList
        communityId={communityId}
        items={pending.data ?? []}
        isLoading={pending.isLoading}
        nowSeconds={Math.floor(Date.now() / 1000)}
        account={account.address}
        cancellingId={cancellingId}
        statusMessage={pendingStatus}
        errorMessage={pendingError}
        onCancel={(actionId) => void handleCancelPending(actionId)}
      />
      <ValuableActionAdminPanel
        communityId={communityId}
        action={selectedAction}
        boundaryValid={boundary.boundaryValid}
        isConnected={account.status === "connected"}
        canCreate
        readinessStatus={readiness.readiness.status}
      />
    </main>
  );
}

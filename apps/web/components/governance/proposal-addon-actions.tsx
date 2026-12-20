"use client";

import { useMemo } from "react";
import { decodeFunctionData, type Abi, type Address, type Hex } from "viem";
import { useChainId } from "wagmi";

import sbtArtifact from "../../abis/ValuableActionSBT.json" assert { type: "json" };
import { useTokenCheck } from "../../hooks/useCommunityToken";
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { getCommunityTokenI18n } from "../../lib/i18n-community-token";

const SBT_ABI = sbtArtifact.abi as Abi;

type Action = { target: Address; data: Hex };
type Community = { sbt: Address; accessManager: Address };

/** The add-on that this action registers in the SBT contract; null for any other action. */
function addedAddon(action: Action, sbt: Address): Address | null {
  if (action.target.toLowerCase() !== sbt.toLowerCase()) return null;
  try {
    const { functionName, args } = decodeFunctionData({ abi: SBT_ABI, data: action.data });
    return functionName === "addAddon" ? (args![0] as Address) : null;
  } catch {
    return null;
  }
}

/** SHI-330: what a voter must know of an add-on that a proposal installs. The check runs here, whoever wrote the proposal. */
export function ProposalAddonActions({ communityId, actions }: { communityId: number; actions: readonly Action[] }) {
  const t = getCommunityTokenI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const sbt = modules?.valuableActionSBT;
  const accessManager = modules?.accessManager;
  const addons = useMemo(() => (sbt ? actions.map((action) => addedAddon(action, sbt)).filter((a): a is Address => a !== null) : []), [actions, sbt]);
  if (!sbt || !accessManager || addons.length === 0) return null;
  return (
    <section className="space-y-3" data-testid="proposal-addons">
      <h2 className="text-lg font-semibold">{t.proposalTitle}</h2>
      {addons.map((address, i) => (
        <AddedAddon key={`${address}-${i}`} address={address} community={{ sbt, accessManager }} />
      ))}
    </section>
  );
}

function AddedAddon({ address, community }: { address: Address; community: Community }) {
  const t = getCommunityTokenI18n();
  const { data: check, isFetching, isError } = useTokenCheck(address, community);
  const problems = check?.problems ?? [];
  return (
    <div className="card-tight space-y-1 text-sm">
      <p className="break-all font-mono">{address}</p>
      {isFetching ? (
        <p role="status">{t.proposalChecking}</p>
      ) : isError || !check ? (
        <p role="alert">{t.proposalUnknown}</p>
      ) : problems.length > 0 ? (
        <p role="alert">{problems.includes("code") || problems.includes("missing") ? t.proposalOther : problems.map((problem) => t.problems[problem]).join(" ")}</p>
      ) : (
        <>
          <p>
            {t.proposalToken}: {check.token!.name} ({check.token!.symbol}). {t.checkPassed}.
          </p>
          <p>{t.warning}</p>
        </>
      )}
    </div>
  );
}

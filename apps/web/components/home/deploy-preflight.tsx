import { getNativeSymbol } from "../../lib/chains/registry";
import type { PreflightAssessment } from "../../lib/deploy/types";
import { getChromeI18n } from "../../lib/i18n-chrome";

type Props = {
  assessment: PreflightAssessment | null;
};

function weiToEth(wei: bigint): string {
  return `${Number(wei) / 1e18}`;
}

export function DeployPreflight({ assessment }: Props) {
  const c = getChromeI18n().deployPreflight;
  if (!assessment) {
    return <p className="text-sm text-muted-foreground">{c.runPrompt}</p>;
  }

  const { funding, sharedInfra } = assessment;
  const currency = getNativeSymbol(assessment.chainId);
  const sharedInfraStatusLabel = assessment.supportedNetwork
    ? (sharedInfra.isUsable ? c.sharedReady : c.sharedMissing)
    : c.sharedSkipped;
  const paramControllerProbe = sharedInfra.paramController;
  const communityRegistryProbe = sharedInfra.communityRegistry;

  return (
    <section className="card space-y-3">
      <h3 className="text-base font-semibold">{c.title}</h3>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        <p>
          {c.wallet}: {assessment.walletConnected ? c.connected : c.disconnected}
        </p>
        <p>
          {c.network}: {assessment.supportedNetwork ? c.supported : c.unsupported}
        </p>
        <p>
          {c.sharedInfra}: {sharedInfraStatusLabel}
        </p>
        <p>
          {c.funds}: {funding.isSufficient ? c.sufficient : c.insufficient}
        </p>
      </div>
      <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
        <p>{c.required}: {weiToEth(funding.requiredWei)} {currency}</p>
        <p>{c.current}: {weiToEth(funding.currentBalanceWei)} {currency}</p>
      </div>
      <div className="card-tight space-y-1 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">{c.sharedDetails}</p>
        <p>
          ParamController: {paramControllerProbe?.address ?? c.notResolved} ({paramControllerProbe?.abiProbePassed ? c.probeOk : c.probeFailed})
        </p>
        <p>
          CommunityRegistry: {communityRegistryProbe?.address ?? c.notResolved} ({communityRegistryProbe?.abiProbePassed ? c.probeOk : c.probeFailed})
        </p>
      </div>
      {assessment.blockingReasons.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
          {assessment.blockingReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-emerald-600">{c.allPassed}</p>
      )}
    </section>
  );
}

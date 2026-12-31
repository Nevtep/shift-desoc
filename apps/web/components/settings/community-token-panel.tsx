"use client";

import { useState } from "react";
import { formatUnits, isAddress, type Abi, type Address } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import sbtArtifact from "../../abis/ValuableActionSBT.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useHasTokenDeployer, useInstalledTokens, useTokenCheck, useTokenState } from "../../hooks/useCommunityToken";
import { useSendTransaction } from "../../hooks/useWriteContract";
import {
  COMMUNITY_TOKEN_ABI,
  COMMUNITY_TOKEN_DECIMALS,
  CREATE2_DEPLOYER,
  hasCode,
  parseAmount,
  recallDeployedToken,
  rememberDeployedToken,
  tokenDeployment,
} from "../../lib/addons/community-token";
import { explainTokenError, getCommunityTokenI18n } from "../../lib/i18n-community-token";
import { getSettingsI18n } from "../../lib/i18n-settings";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { Input } from "../ui/input";

const SBT_ABI = sbtArtifact.abi as Abi;

type Community = { communityId: number; sbt: Address; registry: Address; accessManager: Address };

const formLabels = (title: string): ModuleCallFormLabels => {
  const t = getCommunityTokenI18n();
  return { ...getSettingsI18n(), moduleMissing: t.readError, manualProposal: t.manualProposal, title };
};

/** The optional community token: deploy and install it, or manage the installed one. All reads come from the chain. */
export function CommunityTokenPanel({ communityId }: { communityId: number }) {
  const t = getCommunityTokenI18n();
  const chainId = useChainId();
  const { modules, isError } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const installed = useInstalledTokens(modules?.valuableActionSBT);
  if (!modules) return isError ? <p role="alert">{t.readError}</p> : <p>{t.loading}</p>;
  const { valuableActionSBT: sbt, valuableActionRegistry: registry, accessManager } = modules;
  if (!sbt || !registry || !accessManager) return null;
  const community: Community = { communityId, sbt, registry, accessManager };
  const tokens = installed.data;

  return (
    <section className="space-y-3" data-testid="settings-community-token">
      <h2 className="text-lg font-semibold">{t.title}</h2>
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      <p className="text-sm font-medium" data-testid="community-token-warning">
        {t.warning}
      </p>
      {installed.isError ? (
        <p role="alert">{t.readError}</p>
      ) : !tokens ? (
        <p>{t.loading}</p>
      ) : tokens.length === 0 ? (
        <NewToken community={community} onInstalled={() => void installed.refetch()} />
      ) : (
        <>
          {tokens.length > 1 ? <p className="text-sm">{t.several}</p> : null}
          {tokens.map((address) => (
            // The proposal builder finds the token by itself, so it can only be used when there is one
            <InstalledToken key={address} community={community} address={address} inProposalBuilder={tokens.length === 1} />
          ))}
        </>
      )}
    </section>
  );
}

function NewToken({ community, onInstalled }: { community: Community; onInstalled: () => void }) {
  const t = getCommunityTokenI18n();
  const chainId = useChainId();
  const client = usePublicClient();
  const { address: account } = useAccount();
  const { sendTransactionAsync } = useSendTransaction();
  const deployer = useHasTokenDeployer();
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [token, setToken] = useState(() => recallDeployedToken(chainId, community.communityId) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = isAddress(token.trim()) ? (token.trim() as Address) : null;
  const { data: check, isFetching: isChecking, isError } = useTokenCheck(address, community);
  const ready = Boolean(account && client && deployer.data && name.trim() && symbol.trim());

  async function onDeploy(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await tokenDeployment(community.sbt, name.trim(), symbol.trim());
      // Anyone can have created it: at that address it can only be this same token
      if (!(await hasCode(client!, created.address))) {
        const request = { account: account!, to: CREATE2_DEPLOYER, data: created.data };
        // Simulate first, as every other write
        await client!.estimateGas(request);
        const receipt = await client!.waitForTransactionReceipt({ hash: await sendTransactionAsync(request) });
        // The deployer reverts when it creates nothing. Reading the code now could reach a node that is one block behind
        if (receipt.status !== "success") throw new Error(t.deployReverted);
      }
      rememberDeployedToken(chainId, community.communityId, created.address);
      setToken(created.address);
    } catch (cause) {
      setError(explainTokenError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form onSubmit={onDeploy} className="card-tight space-y-3" aria-label={t.deployTitle}>
        <h3 className="text-base font-semibold">{t.deployTitle}</h3>
        <p className="text-sm text-muted-foreground">{t.deployHelp}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t.name}>{(props) => <Input {...props} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label={t.symbol}>{(props) => <Input {...props} value={symbol} onChange={(e) => setSymbol(e.target.value)} />}</Field>
        </div>
        {deployer.data === false ? <p role="alert">{t.deployerMissing}</p> : null}
        {deployer.isError ? <p role="alert">{t.readError}</p> : null}
        <Button type="submit" busy={busy} disabled={!ready}>
          {t.deploy}
        </Button>
        {busy ? <p role="status">{t.deploying}</p> : null}
        {error ? (
          <p role="alert" className="break-words text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
      <div className="space-y-3">
        <h3 className="text-base font-semibold">{t.installTitle}</h3>
        <p className="text-sm text-muted-foreground">{t.proposalNote}</p>
        <Field label={t.address}>{(props) => <Input {...props} value={token} onChange={(e) => setToken(e.target.value)} />}</Field>
        {address && isChecking ? <p role="status">{t.checking}</p> : null}
        {address && isError ? <p role="alert">{t.checkFailed}</p> : null}
        {address && check?.problems.length ? <p role="alert">{check.problems.map((problem) => t.problems[problem]).join(" ")}</p> : null}
        {address && !isChecking && !isError && check?.token && check.problems.length === 0 ? (
          <>
            <p className="text-sm" data-testid="community-token-check">
              {t.checkPassed}: {check.token.name} ({check.token.symbol})
            </p>
            <ModuleCallForm
              key={address}
              communityId={community.communityId}
              targetId="valuableActionSBT"
              target={community.sbt}
              accessManager={community.accessManager}
              abi={SBT_ABI}
              functionName="addAddon"
              fields={[]}
              buildArgs={() => [address]}
              summary={() => `${t.install}: ${check.token!.name} (${check.token!.symbol}) ${address}`}
              waitForReceipt
              mapError={(cause) => explainTokenError(cause)}
              labels={formLabels(t.install)}
              onSuccess={onInstalled}
            />
          </>
        ) : null}
      </div>
    </>
  );
}

function InstalledToken({ community, address, inProposalBuilder }: { community: Community; address: Address; inProposalBuilder: boolean }) {
  const t = getCommunityTokenI18n();
  const { address: account } = useAccount();
  const { data: state, isError, refetch } = useTokenState(address, community.registry, account);
  if (!state) return isError ? <p role="alert">{t.readError}</p> : <p>{t.loading}</p>;

  const paying = state.actions.filter((action) => action.paysTokens);
  const label = (action: (typeof state.actions)[number]) => `#${action.id} ${action.title}${action.active ? "" : ` (${t.inactive})`}`;
  const show = (amount: bigint) => `${formatUnits(amount, COMMUNITY_TOKEN_DECIMALS)} ${state.symbol}`;
  const form = {
    communityId: community.communityId,
    target: address,
    accessManager: community.accessManager,
    abi: COMMUNITY_TOKEN_ABI,
    waitForReceipt: true,
    mapError: (error: unknown) => explainTokenError(error),
    onSuccess: () => void refetch(),
  };

  return (
    <div className="space-y-3">
      <div className="card-tight space-y-1 text-sm">
        <h3 className="text-base font-semibold">
          {state.name} ({state.symbol})
        </h3>
        <p className="break-all font-mono">{address}</p>
        <p data-testid="community-token-supply">
          {t.supply}: {show(state.supply)}
        </p>
        <p data-testid="community-token-balance">
          {t.balance}: {state.balance === null ? t.connect : show(state.balance)}
        </p>
      </div>
      <div className="space-y-1 text-sm">
        <h3 className="text-base font-semibold">{t.amounts}</h3>
        {state.actions.length === 0 ? <p>{t.noActions}</p> : null}
        <ul>
          {state.actions.map((action) => (
            <li key={action.id} data-testid={`community-token-amount-${action.id}`}>
              {label(action)}: {!action.paysTokens ? t.credential : action.amount > 0n ? show(action.amount) : t.nothing}
            </li>
          ))}
        </ul>
      </div>
      {paying.length < state.actions.length ? <p className="text-sm text-muted-foreground">{t.credentialsHelp}</p> : null}
      {paying.length > 0 ? (
        <ModuleCallForm
          {...form}
          key={paying.map((action) => action.id).join()}
          targetId={inProposalBuilder ? "communityToken" : undefined}
          functionName="setAmount"
          fields={[
            {
              name: "action",
              label: t.action,
              kind: "uint",
              help: t.amountHelp,
              defaultValue: String(paying[0]!.id),
              options: paying.map((action) => ({ value: String(action.id), label: label(action) })),
            },
            { name: "amount", label: t.amount, kind: "text" },
          ]}
          buildArgs={(v) => {
            const amount = parseAmount(String(v.amount));
            if (amount === null) throw new Error(t.amountInvalid);
            return [v.action, amount];
          }}
          summary={(v) => `${t.setAmount}: #${String(v.action)}, ${String(v.amount).trim()} ${state.symbol}`}
          labels={formLabels(t.setAmount)}
        />
      ) : null}
      <p className="text-sm text-muted-foreground">{t.removeHelp}</p>
      <p className="text-sm text-muted-foreground">{t.payLateHelp}</p>
      <ModuleCallForm
        {...form}
        functionName="pay"
        unrestricted
        fields={[{ name: "tokenId", label: t.tokenId, kind: "uint" }]}
        buildArgs={(v) => [v.tokenId]}
        summary={(v) => `${t.payLate}: #${String(v.tokenId)}`}
        labels={formLabels(t.payLate)}
      />
    </div>
  );
}

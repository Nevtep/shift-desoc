"use client";

import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useChainId, useSwitchChain } from "wagmi";
import {
  bpsToPercent,
  isValidRevenuePolicy,
  mintsNoVotingPower,
  percentToBps,
  resolveRevenuePolicy,
  validateFounderSetup,
  type CommunityDeploymentConfig
} from "../../lib/deploy/config";
import { parseFounderWallets } from "../../lib/deploy/initialization";
import type { PreflightAssessment } from "../../lib/deploy/types";
import { getChainName, getDefaultChainId, getNativeSymbol } from "../../lib/chains/registry";
import { getStableTokenOptions } from "../../lib/deploy/stable-tokens";
import { getI18n } from "../../lib/i18n";
import { getWizardPrereqsI18n } from "../../lib/deploy/i18n-wizard-prereqs";
import { getChromeI18n } from "../../lib/i18n-chrome";

function weiToEth(wei: bigint): string {
  const eth = Number(wei) / 1e18;
  return eth >= 1 ? eth.toFixed(2) : eth.toFixed(4);
}

const KNOWN_TEST_ADDRESSES = [
  "0xabc1230000000000000000000000000000000000",
  "0x000000000000000000000000000000000000dead",
  "0x000000000000000000000000000000000000beef"
];

function isLikelyMockAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const lower = addr.toLowerCase();
  return KNOWN_TEST_ADDRESSES.some((a) => lower === a.toLowerCase());
}

function shortenAddress(addr: string): string {
  if (addr.length < 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

const AUTHORITY_OPTIONS = [
  {
    mode: "governance_managed",
    titleKey: "authorityGovernanceManaged",
    descKey: "authorityGovernanceManagedDesc",
    recommended: true
  },
  { mode: "admin_managed", titleKey: "authorityAdminManaged", descKey: "authorityAdminManagedDesc", recommended: false }
] as const;

type Props = {
  value: CommunityDeploymentConfig;
  validationErrors: string[];
  onChange: (next: CommunityDeploymentConfig) => void;
  onCreateCommunity?: () => void;
  isRunning?: boolean;
  preflight: PreflightAssessment | null;
  runPreflight: () => Promise<PreflightAssessment | null>;
  connectedAddress?: `0x${string}`;
  designMode?: boolean;
  onDesignModeChange?: (enabled: boolean) => void;
  onExit?: () => void;
};

/** Percentage input that keeps what the user typed and stores basis points (NaN while it is not a valid one). */
function PercentField({
  id,
  label,
  help,
  invalidText,
  bps,
  onBps
}: {
  id: string;
  label: string;
  help: string;
  invalidText: string;
  bps: number;
  onBps: (bps: number) => void;
}) {
  const [text, setText] = useState(() => (Number.isNaN(bps) ? "" : bpsToPercent(bps)));
  const invalid = Number.isNaN(percentToBps(text));
  return (
    <label className="block space-y-2">
      <span className="text-sm font-medium">{label}</span>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        className="w-full rounded-xl border border-border bg-background px-4 py-3 text-sm focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onBps(percentToBps(e.target.value));
        }}
        aria-label={label}
      />
      <span className="block text-xs text-muted-foreground">{help}</span>
      {invalid ? <span className="block text-xs text-destructive">{invalidText}</span> : null}
    </label>
  );
}

function updateField(
  value: CommunityDeploymentConfig,
  onChange: (next: CommunityDeploymentConfig) => void,
  key: keyof CommunityDeploymentConfig,
  nextValue: string
) {
  onChange({ ...value, [key]: nextValue });
}

export function DeployConfigSteps({
  value,
  validationErrors,
  onChange,
  onCreateCommunity,
  isRunning,
  preflight,
  runPreflight,
  connectedAddress,
  designMode = false,
  onDesignModeChange,
  onExit
}: Props) {
  const t = getI18n().deployConfig;
  const cs = getChromeI18n().deployConfigSteps;
  const CONFIG_STEPS = [
    { key: "name", title: t.stepNameTitle, description: t.stepNameDesc },
    { key: "description", title: t.stepDescriptionTitle, description: t.stepDescriptionDesc },
    { key: "currency", title: t.stepCurrencyTitle, description: t.stepCurrencyDesc },
    { key: "authority", title: t.stepAuthorityTitle, description: t.stepAuthorityDesc },
    { key: "founders", title: t.stepFoundersTitle, description: t.stepFoundersDesc },
    { key: "ready", title: t.stepReadyTitle, description: t.stepReadyDesc }
  ] as const;
  const [stepIndex, setStepIndex] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const configChainId = useChainId();
  // Network the wallet is on (from preflight); falls back to the app chain before the first preflight.
  const chainId = preflight?.chainId ?? configChainId;
  const { switchChain, isPending: isSwitchingChain, error: switchChainError } = useSwitchChain();
  const tokenOptions = getStableTokenOptions(chainId);
  const currentStep = CONFIG_STEPS[stepIndex];
  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === CONFIG_STEPS.length - 1;
  const isPreflightStep = currentStep.key === "ready";
  const walletAddr = connectedAddress ?? preflight?.connectedAddress;
  const likelyMock = isLikelyMockAddress(walletAddr);

  // A single currency is the only choice: keep it selected, following chain changes.
  const onlyTokenAddress = tokenOptions.length === 1 ? tokenOptions[0].address : null;
  useEffect(() => {
    if (onlyTokenAddress && value.treasuryStableToken !== onlyTokenAddress) {
      onChange({ ...value, treasuryStableToken: onlyTokenAddress, supportedTokensCsv: onlyTokenAddress });
    }
  }, [onlyTokenAddress, value, onChange]);

  useEffect(() => {
    if (isPreflightStep) void runPreflight();
  }, [isPreflightStep, runPreflight]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await runPreflight();
    } finally {
      setIsRefreshing(false);
    }
  }, [runPreflight]);

  const founderErrors = validateFounderSetup(value);
  const prereqs = getWizardPrereqsI18n();
  const arbitrator = (value.commerceArbitrator ?? "").trim();
  const arbitratorInvalid = Boolean(arbitrator) && (!/^0x[a-fA-F0-9]{40}$/.test(arbitrator) || /^0x0{40}$/.test(arbitrator));
  const investmentArbitrator = (value.investmentArbitrator ?? "").trim();
  const workOffersArbitrator = (value.workOffersArbitrator ?? "").trim();
  const workOffersArbitratorInvalid =
    Boolean(workOffersArbitrator) && (!/^0x[a-fA-F0-9]{40}$/.test(workOffersArbitrator) || /^0x0{40}$/.test(workOffersArbitrator));
  const investmentArbitratorInvalid =
    Boolean(investmentArbitrator) && (!/^0x[a-fA-F0-9]{40}$/.test(investmentArbitrator) || /^0x0{40}$/.test(investmentArbitrator));
  const canGoNext = (() => {
    if (stepIndex === 0) return value.communityName.trim().length > 0;
    if (stepIndex === 1) return value.communityDescription.trim().length > 0;
    if (stepIndex === 2) return value.treasuryStableToken.trim().length > 0 && isValidRevenuePolicy(value);
    if (stepIndex === 3) return Boolean(value.authorityMode) && !arbitratorInvalid && !investmentArbitratorInvalid && !workOffersArbitratorInvalid;
    if (stepIndex === 4) return founderErrors.length === 0;
    return false;
  })();
  const preflightPassed = !preflight || preflight.blockingReasons.length === 0;
  const blockedByInsufficientFunds =
    preflight?.blockingReasons.some((r) => r.toLowerCase().includes("insufficient")) ?? false;
  const zeroPower = mintsNoVotingPower(value);
  const [zeroPowerAcknowledged, setZeroPowerAcknowledged] = useState(false);
  const zeroPowerWarning = zeroPower ? (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <p>{prereqs.zeroPowerWarning}</p>
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" checked={zeroPowerAcknowledged} onChange={(e) => setZeroPowerAcknowledged(e.target.checked)} />
        <span>{prereqs.zeroPowerAck}</span>
      </label>
    </div>
  ) : null;
  const canCreate =
    (!zeroPower || zeroPowerAcknowledged) &&
    validationErrors.length === 0 &&
    value.treasuryStableToken.trim().length > 0 &&
    Boolean(value.authorityMode) &&
    (preflightPassed || (designMode && blockedByInsufficientFunds));

  function handleNext() {
    if (isLastStep && canCreate && onCreateCommunity) {
      onCreateCommunity();
    } else if (canGoNext && !isLastStep) {
      setStepIndex((i) => i + 1);
    }
  }

  function handleBack() {
    if (!isFirstStep) setStepIndex((i) => i - 1);
  }

  function handleSelectToken(address: string) {
    onChange({
      ...value,
      treasuryStableToken: address,
      supportedTokensCsv: address
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-center">
        <div className="flex items-start gap-2">
          {CONFIG_STEPS.map((step, i) => (
          <div key={step.key} className="flex items-start gap-2">
            <div
              className={`flex size-8 items-center justify-center rounded-full text-sm font-medium ${
                i < stepIndex ? "bg-primary text-primary-foreground" : i === stepIndex ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
            >
              {i < stepIndex ? "✓" : i + 1}
            </div>
            {i < CONFIG_STEPS.length - 1 ? (
              <div className={`mt-4 h-0.5 w-6 shrink-0 ${i < stepIndex ? "bg-primary" : "bg-muted"}`} />
            ) : null}
          </div>
        ))}
        </div>
      </div>

      <div className="space-y-4">
        <div>
          <h3 className="text-lg font-semibold">{currentStep.title}</h3>
          <p className="text-sm text-muted-foreground">{currentStep.description}</p>
        </div>

        {currentStep.key === "name" && (
          <label className="block space-y-2">
            <span className="text-sm font-medium">{t.labelCommunityName}</span>
            <input
              id="community-name"
              type="text"
              className="w-full rounded-xl border border-border bg-background px-4 py-3 focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
              value={value.communityName}
              onChange={(e) => updateField(value, onChange, "communityName", e.target.value)}
              placeholder={t.placeholderCommunityName}
              autoFocus
              aria-label={t.labelCommunityName}
            />
          </label>
        )}

        {currentStep.key === "description" && (
          <label className="block space-y-2">
            <span className="text-sm font-medium">{t.labelDescription}</span>
            <textarea
              id="community-description"
              className="min-h-24 w-full rounded-xl border border-border bg-background px-4 py-3 focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
              value={value.communityDescription}
              onChange={(e) => updateField(value, onChange, "communityDescription", e.target.value)}
              placeholder={t.placeholderDescription}
              autoFocus
              aria-label={t.labelDescription}
            />
          </label>
        )}

        {currentStep.key === "currency" && (
          <div className="space-y-2">
            <span className="text-sm font-medium">{t.labelCurrency}</span>
            <p className="text-xs text-muted-foreground">{t.currencyHelp}</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {tokenOptions.map((opt) => (
                <button
                  key={opt.address}
                  type="button"
                  onClick={() => handleSelectToken(opt.address)}
                  className={`flex cursor-pointer items-center justify-between rounded-lg border border-border bg-background/80 px-3 py-2 text-left text-sm transition-colors ${
                    value.treasuryStableToken === opt.address
                      ? "border-primary/50"
                      : "hover:border-primary/30"
                  }`}
                >
                  <span>{opt.label}</span>
                  {value.treasuryStableToken === opt.address ? (
                    <span className="text-sm font-medium text-primary">{t.selected}</span>
                  ) : null}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
              <PercentField
                id="investor-share-cap"
                label={prereqs.investorShareCapLabel}
                help={prereqs.investorShareCapHelp}
                invalidText={prereqs.percentInvalid}
                bps={resolveRevenuePolicy(value).investorShareCapBps}
                onBps={(bps) => onChange({ ...value, investorShareCapBps: bps })}
              />
              <PercentField
                id="work-share"
                label={prereqs.workShareLabel}
                help={prereqs.workShareHelp}
                invalidText={prereqs.percentInvalid}
                bps={resolveRevenuePolicy(value).workShareBps}
                onBps={(bps) => onChange({ ...value, workShareBps: bps })}
              />
            </div>
          </div>
        )}

        {currentStep.key === "authority" && (
          <div role="radiogroup" aria-label={t.stepAuthorityTitle} className="grid grid-cols-1 gap-2">
            {AUTHORITY_OPTIONS.map((opt) => {
              const selected = value.authorityMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onChange({ ...value, authorityMode: opt.mode })}
                  className={`cursor-pointer rounded-lg border border-border bg-background/80 px-3 py-2 text-left text-sm transition-colors ${
                    selected ? "border-primary/50" : "hover:border-primary/30"
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium">{t[opt.titleKey]}</span>
                    {opt.recommended ? (
                      <span className="text-xs font-medium text-primary">{t.recommended}</span>
                    ) : null}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">{t[opt.descKey]}</span>
                </button>
              );
            })}
          </div>
        )}

        {currentStep.key === "authority" && (
          <div className="space-y-2">
            <label className="block space-y-2">
              <span className="text-sm font-medium">{prereqs.arbitratorLabel}</span>
              <input
                id="commerce-arbitrator"
                type="text"
                className="w-full rounded-xl border border-border bg-background px-4 py-3 font-mono text-xs focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
                value={value.commerceArbitrator ?? ""}
                onChange={(e) => updateField(value, onChange, "commerceArbitrator", e.target.value)}
                placeholder="0x…"
                aria-label={prereqs.arbitratorLabel}
              />
            </label>
            <p className="text-xs text-muted-foreground">{prereqs.arbitratorHelp}</p>
            {arbitratorInvalid ? <p className="text-xs text-destructive">{prereqs.arbitratorInvalid}</p> : null}
            <label className="block space-y-2">
              <span className="text-sm font-medium">{prereqs.investmentArbitratorLabel}</span>
              <input
                id="investment-arbitrator"
                type="text"
                className="w-full rounded-xl border border-border bg-background px-4 py-3 font-mono text-xs focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
                value={value.investmentArbitrator ?? ""}
                onChange={(e) => updateField(value, onChange, "investmentArbitrator", e.target.value)}
                placeholder="0x…"
                aria-label={prereqs.investmentArbitratorLabel}
              />
            </label>
            <p className="text-xs text-muted-foreground">{prereqs.investmentArbitratorHelp}</p>
            {investmentArbitratorInvalid ? <p className="text-xs text-destructive">{prereqs.arbitratorInvalid}</p> : null}
            <label className="block space-y-2">
              <span className="text-sm font-medium">{prereqs.workOffersArbitratorLabel}</span>
              <input
                id="work-offers-arbitrator"
                type="text"
                className="w-full rounded-xl border border-border bg-background px-4 py-3 font-mono text-xs focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
                value={value.workOffersArbitrator ?? ""}
                onChange={(e) => updateField(value, onChange, "workOffersArbitrator", e.target.value)}
                placeholder="0x…"
                aria-label={prereqs.workOffersArbitratorLabel}
              />
            </label>
            <p className="text-xs text-muted-foreground">{prereqs.workOffersArbitratorHelp}</p>
            {workOffersArbitratorInvalid ? <p className="text-xs text-destructive">{prereqs.arbitratorInvalid}</p> : null}
          </div>
        )}

        {currentStep.key === "founders" && (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{t.foundersHelp}</p>
            <label className="block space-y-2">
              <span className="text-sm font-medium">{t.labelFounderWallets}</span>
              <textarea
                id="founder-wallets"
                className="min-h-20 w-full rounded-xl border border-border bg-background px-4 py-3 font-mono text-xs focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
                value={value.founderWalletsCsv ?? ""}
                onChange={(e) => updateField(value, onChange, "founderWalletsCsv", e.target.value)}
                placeholder={t.placeholderFounderWallets}
                aria-label={t.labelFounderWallets}
              />
            </label>
            <label className="block space-y-2">
              <span className="text-sm font-medium">{t.labelInitialAmount}</span>
              <input
                id="initial-token-amount"
                type="text"
                inputMode="numeric"
                className="w-full rounded-xl border border-border bg-background px-4 py-3 focus:border-secondary focus:outline-none focus:ring-2 focus:ring-secondary/20"
                value={value.initialTokenAmount ?? ""}
                onChange={(e) => updateField(value, onChange, "initialTokenAmount", e.target.value)}
                placeholder="100"
                aria-label={t.labelInitialAmount}
              />
            </label>
            {founderErrors.length > 0 ? (
              <p className="text-xs text-destructive">
                {value.authorityMode === "governance_managed" &&
                !(value.founderWalletsCsv ?? "").trim() &&
                !(value.initialTokenAmount ?? "").trim()
                  ? t.foundersRequiredGovernance
                  : t.foundersInvalid}
              </p>
            ) : null}
            {zeroPowerWarning}
          </div>
        )}

        {currentStep.key === "ready" && (
          <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
            <p className="text-sm">
              {t.authorityModeSummary}:{" "}
              {value.authorityMode === "admin_managed"
                ? t.authorityAdminManaged
                : value.authorityMode === "governance_managed"
                  ? t.authorityGovernanceManaged
                  : "—"}
            </p>
            {(value.initialTokenAmount ?? "").trim() ? (
              <p className="text-sm">
                {t.foundersSummary
                  .replace("{count}", String(parseFounderWallets(value.founderWalletsCsv).addresses.length))
                  .replace("{amount}", (value.initialTokenAmount ?? "").trim())}
              </p>
            ) : null}
            {zeroPowerWarning}
            {!preflight && !isRefreshing ? (
              <p className="text-sm text-muted-foreground">{t.checking}</p>
            ) : (
              <>
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{t.preflightCheck}</span>
                <button
                  type="button"
                  disabled={isRefreshing}
                  onClick={() => void handleRefresh()}
                  className="flex items-center gap-1.5 text-xs text-primary underline hover:no-underline disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isRefreshing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      {t.refreshing}
                    </>
                  ) : (
                    t.refresh
                  )}
                </button>
              </div>
              {likelyMock && walletAddr ? (
                <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {t.testAddress.replace("{address}", walletAddr)}
                </p>
              ) : null}
              {walletAddr && !likelyMock ? (
                <p className="break-all text-xs text-muted-foreground font-mono" title={walletAddr}>
                  {t.wallet}: {shortenAddress(walletAddr)} — {walletAddr}
                </p>
              ) : null}
                {preflight ? (
                  <>
                    <div className="grid gap-2 text-sm sm:grid-cols-2">
                      <p>
                        {t.wallet}:{" "}
                        <span className={preflight.walletConnected ? "text-primary" : "text-destructive"}>
                          {preflight.walletConnected ? t.connected : t.disconnected}
                        </span>
                      </p>
                      <p>
                        {t.network}:{" "}
                        <span className={preflight.supportedNetwork ? "text-primary" : "text-destructive"}>
                          {getChainName(chainId)}
                          {preflight.supportedNetwork ? ` (${t.supported})` : ` (${t.unsupported})`}
                        </span>
                      </p>
                      <p>
                        {t.balance}: {weiToEth(preflight.funding.currentBalanceWei)} {getNativeSymbol(chainId)} {t.network.toLowerCase()}{" "}
                        {getChainName(chainId)}
                        {preflight.funding.isSufficient ? (
                          <span className="ml-1 text-primary">({t.sufficient})</span>
                        ) : (
                          <span className="ml-1 text-destructive">({t.insufficient})</span>
                        )}
                      </p>
                      <p className="text-muted-foreground">
                        {t.required}: ~{weiToEth(preflight.funding.requiredWei)} {getNativeSymbol(chainId)} gas
                      </p>
                    </div>
                    {preflight.blockingReasons.length > 0 ? (
                      <>
                        {preflight.walletConnected && !preflight.supportedNetwork ? (
                          <div className="space-y-2">
                            <button
                              type="button"
                              disabled={isSwitchingChain}
                              onClick={() => switchChain({ chainId: getDefaultChainId() })}
                              className="cursor-pointer rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
                            >
                              {cs.switchWalletTo(getChainName(getDefaultChainId()))}
                            </button>
                            {switchChainError ? (
                              <p className="text-xs text-destructive">
                                {cs.switchNetworkFailed}
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                        <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
                          {preflight.blockingReasons.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                        </ul>
                        {blockedByInsufficientFunds && onDesignModeChange ? (
                          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3">
                            <p className="mb-2 text-xs text-amber-800">
                              {cs.designModeHint}
                            </p>
                            <button
                              type="button"
                              onClick={() => onDesignModeChange(!designMode)}
                              className="cursor-pointer rounded-lg bg-amber-200 px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-300"
                            >
                              {designMode ? cs.designModeOff : cs.designModeOn}
                            </button>
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="text-sm font-medium text-primary">{t.allChecksPassed}</p>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">{t.refreshingStatus}</p>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {currentStep.key === "authority" && !value.authorityMode ? (
        <p className="text-sm text-destructive">{t.selectAuthorityMode}</p>
      ) : null}
      {currentStep.key === "currency" && !value.treasuryStableToken.trim() ? (
        <p className="text-sm text-destructive">{t.selectCurrency}</p>
      ) : null}

      <div className="flex items-center justify-between gap-4">
        {isFirstStep && onExit ? (
          <button
            type="button"
            onClick={onExit}
            className="btn-ghost flex cursor-pointer items-center"
          >
            {t.exit}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleBack}
            disabled={isFirstStep}
            className="btn-ghost flex cursor-pointer items-center disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ChevronLeft className="mr-1 h-4 w-4" />
            {t.back}
          </button>
        )}
        <span className="text-sm text-muted-foreground">
          {t.stepOf.replace("{current}", String(stepIndex + 1)).replace("{total}", String(CONFIG_STEPS.length))}
        </span>
        <button
          type="button"
          onClick={handleNext}
          disabled={isLastStep ? !canCreate || isRunning : !canGoNext || isRunning}
          className="btn-primary flex cursor-pointer items-center disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isLastStep
            ? designMode
              ? t.simulateDeploy
              : t.createCommunity
            : t.next}
          {!isLastStep ? <ChevronRight className="ml-1 h-4 w-4" /> : null}
        </button>
      </div>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import type { AuthorityMode, VerificationCheckResult } from "../../lib/deploy/types";
import { getI18n } from "../../lib/i18n";

const FRIENDLY_LABELS: Record<string, string> = {
  MODULE_WIRING_VALUABLE_ACTION_REGISTRY: "Registry de módulos",
  VPT_COMMUNITY_INITIALIZED: "Token de verificación",
  ROLE_RR_POSITION_MANAGER: "Rol de gestor de posiciones",
  ROLE_VERIFIER_MANAGER_CALLER_ENGAGEMENTS: "Rol de jurados en engagements",
  ROLE_RR_DISTRIBUTOR: "Distribuidor de ingresos",
  ROLE_COMMERCE_DISPUTES_CALLER: "Roles del módulo de disputas",
  ROLE_STORE_CHECKOUT_CALLER: "Rol de la tienda para descontar stock",
  ROLE_POSITION_SANCTIONS: "Rol de sanciones sobre posiciones",
  COMMERCE_HOUSING_STOCK_PROVIDER: "Vivienda conectada a la tienda",
  ROLE_COHORT_REVENUE_ROUTER: "Rol de revenue router en cohortes",
  ROLE_HOUSING_MARKETPLACE_CALLER: "Rol de housing en marketplace",
  ROLE_COHORT_INVESTMENT_RECORDER: "Rol de registro de inversion en cohortes",
  ROLE_VA_ISSUER_POSITION_MANAGER: "Rol issuer en PositionManager",
  ROLE_VA_ISSUER_INVESTMENT_COHORT_MANAGER: "Rol issuer en InvestmentCohortManager",
  ROLE_VA_ISSUER_CREDENTIAL_MANAGER: "Rol issuer en CredentialManager",
  ROLE_MEMBERSHIP_MINTER_ENGAGEMENTS: "Rol minter de membresia en Engagements",
  ROLE_VA_SBT_MANAGER_REGISTRY: "Rol manager SBT en ValuableActionRegistry",
  MARKETPLACE_COMMUNITY_ACTIVE: "Tienda abierta",
  REVENUE_ROUTER_TREASURY_SET: "Tesorería configurada",
  MARKETPLACE_PAYMENT_TOKEN_SET: "Pagos de la tienda en USDC",
  REVENUE_ROUTER_PAYMENT_TOKEN_SUPPORTED: "Ingresos en USDC",
  REVENUE_ROUTER_TREASURY_COLLECTION: "La tesorería puede cobrar su parte de las ventas",
  COMMERCE_DISPUTE_RECEIVER_SET: "Disputas conectadas al marketplace",
  COMMERCE_ARBITRATOR_SET: "Árbitro de comercio configurado",
  INVESTMENT_ARBITRATOR_SET: "Árbitro de hitos de inversión configurado",
  MODULES_COMMUNITY_ID: "Todos los módulos pertenecen a esta comunidad",
  WORK_OFFERS_REGISTERED: "Ofertas de trabajo registradas en la comunidad",
  WORK_OFFERS_TREASURY_CALL: "La tesorería puede publicar ofertas de trabajo",
  WORK_OFFERS_ARBITRATOR_SET: "Árbitro de ofertas de trabajo configurado",
  INVESTOR_REGISTRY_ROUTER: "Cohortes cobran del revenue router de la comunidad",
  INVESTOR_REGISTRY_COHORT_MANAGER: "Cohortes administradas por el gestor de rondas",
  INVESTOR_REGISTRY_APPROVAL: "Aprobación de inversores conectada a las cohortes",
  INVESTOR_MARKETPLACE_APPROVAL: "Aprobación de inversores conectada a la tienda",
  INVESTOR_MARKETPLACE_ROUTER: "La tienda usa el revenue router de la comunidad",
  ROLE_INVESTOR_APPROVAL_OBJECTION: "Rol de la tienda para abrir objeciones de moneda",
  ADMIN_APPROVER_ROLE: "Rol de aprobador en la wallet admin"
};

const VERIFY_CHECK_KEYS = [
  "MODULE_WIRING_VALUABLE_ACTION_REGISTRY",
  "VPT_COMMUNITY_INITIALIZED",
  "ROLE_RR_POSITION_MANAGER",
  "ROLE_VERIFIER_MANAGER_CALLER_ENGAGEMENTS",
  "ROLE_RR_DISTRIBUTOR",
  "ROLE_COMMERCE_DISPUTES_CALLER",
  "ROLE_STORE_CHECKOUT_CALLER",
  "ROLE_POSITION_SANCTIONS",
  "ROLE_COHORT_REVENUE_ROUTER",
  "ROLE_HOUSING_MARKETPLACE_CALLER",
  "ROLE_COHORT_INVESTMENT_RECORDER",
  "ROLE_VA_ISSUER_POSITION_MANAGER",
  "ROLE_VA_ISSUER_INVESTMENT_COHORT_MANAGER",
  "ROLE_VA_ISSUER_CREDENTIAL_MANAGER",
  "ROLE_MEMBERSHIP_MINTER_ENGAGEMENTS",
  "ROLE_VA_SBT_MANAGER_REGISTRY",
  "MARKETPLACE_COMMUNITY_ACTIVE",
  "REVENUE_ROUTER_TREASURY_SET",
  "MARKETPLACE_PAYMENT_TOKEN_SET",
  "REVENUE_ROUTER_PAYMENT_TOKEN_SUPPORTED",
  "REVENUE_ROUTER_TREASURY_COLLECTION",
  "COMMERCE_HOUSING_STOCK_PROVIDER",
  "COMMERCE_DISPUTE_RECEIVER_SET",
  "INVESTOR_REGISTRY_ROUTER",
  "INVESTOR_REGISTRY_COHORT_MANAGER",
  "INVESTOR_REGISTRY_APPROVAL",
  "INVESTOR_MARKETPLACE_APPROVAL",
  "INVESTOR_MARKETPLACE_ROUTER",
  "ROLE_INVESTOR_APPROVAL_OBJECTION",
  "MODULES_COMMUNITY_ID",
  "WORK_OFFERS_REGISTERED",
  "WORK_OFFERS_TREASURY_CALL"
] as const;

type Props = {
  results: VerificationCheckResult[];
  isVerifying?: boolean;
  authorityMode?: AuthorityMode | "";
};

type DisplayVerificationItem = {
  key: string;
  label: string;
  passed?: boolean;
  failureReason?: string;
  warning?: string;
  polarity?: "positive" | "negative";
};

function CheckRow({
  label,
  passed,
  failureReason,
  warning,
  polarity,
  isLoading,
  delayMs
}: {
  label: string;
  passed?: boolean;
  failureReason?: string;
  warning?: string;
  polarity?: "positive" | "negative";
  isLoading: boolean;
  delayMs: number;
}) {
  const t = getI18n().verification;
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!isLoading && passed !== undefined) {
      const t = setTimeout(() => setRevealed(true), delayMs);
      return () => clearTimeout(t);
    }
  }, [isLoading, passed, delayMs]);

  const showLoading = isLoading || (passed !== undefined && !revealed);
  const showResult = !isLoading && passed !== undefined && revealed;

  return (
    <li className="rounded-lg border border-border bg-background/80 px-3 py-2 transition-colors">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-foreground">
          {label}
          {polarity ? (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {polarity === "positive" ? t.positiveCheck : t.negativeCheck}
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {showLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden />
              <span className="text-xs text-muted-foreground">{t.checking}</span>
            </>
          ) : showResult ? (
            passed ? (
              <span className="flex items-center gap-1.5 text-sm font-medium text-primary">
                <Check className="h-4 w-4" aria-hidden />
                {t.pass}
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-sm font-medium text-destructive">
                <X className="h-4 w-4" aria-hidden />
                {t.fail}
              </span>
            )
          ) : null}
        </span>
      </div>
      {showResult && !passed && failureReason ? (
        <p className="mt-1 text-xs text-destructive">{failureReason}</p>
      ) : null}
      {showResult && passed && warning ? <p className="mt-1 break-words text-xs text-amber-800">{warning}</p> : null}
    </li>
  );
}

export function DeployVerificationResults({ results, isVerifying, authorityMode }: Props) {
  const t = getI18n().verification;
  const hasResults = results.length > 0;
  const showSection = hasResults || isVerifying;

  if (!showSection) return null;

  const items: DisplayVerificationItem[] = hasResults
    ? results.map((item) => ({
        key: item.key,
        label: item.label,
        passed: item.passed,
        failureReason: item.failureReason,
        warning: item.warning,
        polarity: item.polarity
      }))
    : VERIFY_CHECK_KEYS.map((key) => ({
        key,
        label: FRIENDLY_LABELS[key] ?? key.replace(/_/g, " ")
      }));

  return (
    <section className="mx-auto w-full max-w-2xl space-y-2">
      {authorityMode ? (
        <p className="text-sm font-medium text-foreground">
          {t.verifiedMode}: {authorityMode === "admin_managed" ? t.adminManaged : t.governanceManaged}
        </p>
      ) : null}
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {items.map((item, i) => (
          <CheckRow
            key={item.key}
            label={FRIENDLY_LABELS[item.key] ?? item.label}
            passed={item.passed}
            failureReason={item.failureReason}
            warning={item.warning}
            polarity={item.polarity}
            isLoading={isVerifying || !hasResults}
            delayMs={600 + i * 320}
          />
        ))}
      </ul>
    </section>
  );
}


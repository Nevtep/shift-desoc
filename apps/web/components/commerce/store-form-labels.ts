import { getEconomyI18n } from "../../lib/i18n-economy";
import { getStoreI18n } from "../../lib/i18n-commerce-store";
import type { ModuleCallFormLabels } from "../admin/module-call-form";

/** Labels every store form shares; the form title is the only thing that changes per action. */
export function storeFormLabels(title: string): ModuleCallFormLabels {
  const t = getStoreI18n();
  const c = getEconomyI18n().common;
  return {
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
  };
}

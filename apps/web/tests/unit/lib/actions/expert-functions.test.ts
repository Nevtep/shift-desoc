import { describe, expect, it } from "vitest";

import { getAllowlistedSignatures } from "../../../../lib/actions/allowlist";
import { getAllowlistedFunctionsForTarget, getComposerFunctionsForTarget } from "../../../../lib/actions/expert-functions";
import { listGuidedTemplates } from "../../../../lib/actions/guided-templates";
import { getTargetAbi } from "../../../../lib/actions/registry";

describe("expert-functions", () => {
  it("returns only exact allowlisted signatures", () => {
    const signatures = getAllowlistedSignatures("treasuryAdapter");
    const functions = getAllowlistedFunctionsForTarget(getTargetAbi("treasuryAdapter"), signatures);

    expect(functions.map((entry) => entry.signature)).toEqual(signatures);
    expect(functions.every((entry) => signatures.includes(entry.signature))).toBe(true);
  });

  it("returns empty array when target has no allowlisted signatures", () => {
    const functions = getAllowlistedFunctionsForTarget(getTargetAbi("verifierManager"), []);
    expect(functions).toEqual([]);
  });

  it("allowlists activate, the authority propose path and reject, but not the member-callable propose", () => {
    const signatures = getAllowlistedSignatures("valuableActionRegistry");
    const functions = getAllowlistedFunctionsForTarget(getTargetAbi("valuableActionRegistry"), signatures);
    const names = functions.map((entry) => entry.functionName);

    expect(names).toContain("activateFromGovernance");
    expect(names).toContain("rejectPendingValuableAction");
    expect(names).toContain("proposeValuableActionByAuthority");
    expect(names).not.toContain("proposeValuableAction");
  });

  it("hides both propose paths from the proposal composer, keeping activate and reject", () => {
    const signatures = getAllowlistedSignatures("valuableActionRegistry");
    const names = getComposerFunctionsForTarget(getTargetAbi("valuableActionRegistry"), signatures).map(
      (entry) => entry.functionName
    );
    expect(names).not.toContain("proposeValuableAction");
    expect(names).not.toContain("proposeValuableActionByAuthority");
    expect(names).toContain("activateFromGovernance");
    expect(names).toContain("rejectPendingValuableAction");
  });

  it("does not offer a guided template for proposeValuableAction", () => {
    expect(listGuidedTemplates().map((template) => template.id)).not.toContain("var.proposeValuableAction");
  });
});


import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ValuableActionSubmitPreview } from "../../../../components/valuable-actions/valuable-action-submit-preview";
import { validateValuableActionForm } from "../../../../components/valuable-actions/valuable-action-form";

describe("valuable action form preview", () => {
  it("validates title before submit", () => {
    const errors = validateValuableActionForm({
      title: "",
      metadataCid: "",
      ruleSummary: "rule",
      evidenceSummary: "Verify linked artifacts",
      evidenceRequirements: "Artifact URL",
      verificationChecklist: "Matches requested scope",
      referenceLinks: "https://example.com/spec",
      category: "ENGAGEMENT_ONE_SHOT",
      verifierPolicy: "JURY",
      membershipTokenReward: 0,
      jurorsMin: 1,
      panelSize: 1,
      verifyWindow: 1,
      cooldownPeriod: 1,
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it.each([[3599, true], [3600, false]])("a time to vote of %i seconds is refused: %s", (verifyWindow, refused) => {
    const errors = validateValuableActionForm({
      title: "Review", metadataCid: "", ruleSummary: "r", evidenceSummary: "s", evidenceRequirements: "url", verificationChecklist: "", referenceLinks: "",
      category: "ENGAGEMENT_ONE_SHOT", verifierPolicy: "JURY", membershipTokenReward: 1, jurorsMin: 1, panelSize: 1, verifyWindow, cooldownPeriod: 1,
    });
    expect(errors).toEqual(refused ? ["Verify window must be at least 1 hour (3600 seconds)"] : []);
  });

  it("renders payload summary", () => {
    render(
      <ValuableActionSubmitPreview
        payload={{
          title: "Review PRs",
          metadataCid: "cid://abc",
          ruleSummary: "Must include evidence",
          evidenceSummary: "Review proof and merged commit",
          evidenceRequirements: "Merged PR URL\nCommit hash",
          verificationChecklist: "Matches task acceptance criteria",
          referenceLinks: "https://example.com/workflow",
          category: "ENGAGEMENT_ONE_SHOT",
          verifierPolicy: "JURY",
          membershipTokenReward: 10,
          jurorsMin: 3,
          panelSize: 5,
          verifyWindow: 3600,
          cooldownPeriod: 600,
        }}
      />
    );

    expect(screen.getByText("Membership reward (whole tokens): 10")).toBeInTheDocument();
    expect(screen.getByText(/Review PRs/i)).toBeInTheDocument();
    expect(screen.getByText(/cid:\/\/abc/i)).toBeInTheDocument();
    expect(screen.getByText(/Cooldown: 600s/i)).toBeInTheDocument();
    expect(screen.getByText(/Panel: 3 of 5/i)).toBeInTheDocument();
    expect(screen.queryByText(/Proposal threshold/i)).not.toBeInTheDocument();
  });
});

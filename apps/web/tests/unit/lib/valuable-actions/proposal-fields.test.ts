import { describe, expect, it } from "vitest";

import {
  VALUABLE_ACTION_FIELDS,
  buildValuableActionParamsJson,
  getValuableActionFormDefaults,
  validateValuableActionForm
} from "../../../../lib/valuable-actions/proposal-fields";
import {
  encodeGuidedTemplateCalldata,
  getGuidedTemplateById
} from "../../../../lib/actions/guided-templates";

const REFERENCE_JSON =
  '{"membershipTokenReward":5,"communityTokenReward":100,"investorSBTReward":0,"category":1,"rules":"0x0000000000000000000000000000000000000000000000000000000000000000","verifyWindow":604800,"verifierPolicy":3,"metadataCIDHash":"0x2222222222222222222222222222222222222222222222222222222222222222","jurorsMin":2,"panelSize":3,"quorumBps":6000,"minVotingPowerToVote":0,"minVotingPowerToPropose":0,"slashAmount":0,"cooldownPeriod":86400,"revocable":true,"evidenceTypes":1,"proposalThreshold":0,"proposer":"0x0000000000000000000000000000000000001015","evidenceSpecCID":"ipfs://shift/valuable-action-spec","titleTemplate":"Ship feature","automationRules":["0x3333333333333333333333333333333333333333333333333333333333333333"],"activationDelay":0,"deprecationWarning":0}';

const PROPOSAL_REF = "0x4444444444444444444444444444444444444444444444444444444444444444";

function filled() {
  return {
    ...getValuableActionFormDefaults(),
    membershipTokenReward: "5",
    communityTokenReward: "100",
    category: "1",
    verifierPolicy: "3",
    metadataCIDHash: "0x2222222222222222222222222222222222222222222222222222222222222222",
    evidenceTypes: "1",
    proposer: "0x0000000000000000000000000000000000001015",
    evidenceSpecCID: "ipfs://shift/valuable-action-spec",
    titleTemplate: "Ship feature",
    automationRules: "0x3333333333333333333333333333333333333333333333333333333333333333"
  };
}

describe("valuable action proposal fields", () => {
  it("covers every field of the proposeValuableAction tuple, in ABI order", () => {
    const template = getGuidedTemplateById("var.proposeValuableAction")!;
    const tupleTypes = template.signature
      .slice(template.signature.indexOf("((") + 2, template.signature.indexOf("),bytes32)"))
      .split(",");
    expect(VALUABLE_ACTION_FIELDS).toHaveLength(tupleTypes.length);
    expect(VALUABLE_ACTION_FIELDS.map((f) => f.abiType)).toEqual(tupleTypes);
    expect(VALUABLE_ACTION_FIELDS.map((f) => f.key)).toEqual(
      Object.keys(JSON.parse(REFERENCE_JSON))
    );
  });

  it("builds calldata identical to the JSON path", () => {
    const template = getGuidedTemplateById("var.proposeValuableAction")!;
    const fromJson = encodeGuidedTemplateCalldata(template, { paramsJson: REFERENCE_JSON, proposalRef: PROPOSAL_REF });
    const fromForm = encodeGuidedTemplateCalldata(template, {
      paramsJson: buildValuableActionParamsJson(filled()),
      proposalRef: PROPOSAL_REF
    });
    expect(fromForm.calldata).toBe(fromJson.calldata);
    expect(fromForm.argsPreview).toEqual(fromJson.argsPreview);
  });

  it("parses several automation rules and booleans", () => {
    const values = {
      ...filled(),
      revocable: "false",
      automationRules: "0x3333333333333333333333333333333333333333333333333333333333333333\n0x4444444444444444444444444444444444444444444444444444444444444444"
    };
    const parsed = JSON.parse(buildValuableActionParamsJson(values));
    expect(parsed.revocable).toBe(false);
    expect(parsed.automationRules).toHaveLength(2);
  });

  it("has no errors for valid input and for the defaults plus required text", () => {
    expect(validateValuableActionForm(filled())).toEqual({});
  });

  it("reports inline errors per field", () => {
    const errors = validateValuableActionForm({
      ...filled(),
      membershipTokenReward: "-1",
      verifyWindow: "4294967296",
      category: "9",
      metadataCIDHash: "0x12",
      proposer: "nope",
      evidenceSpecCID: "  ",
      titleTemplate: "",
      automationRules: "0xabc",
      quorumBps: "10001",
      jurorsMin: "5",
      panelSize: "3"
    });
    expect(errors.membershipTokenReward).toBe("uint");
    expect(errors.verifyWindow).toBe("overflow");
    expect(errors.category).toBe("option");
    expect(errors.metadataCIDHash).toBe("bytes32");
    expect(errors.proposer).toBe("address");
    expect(errors.evidenceSpecCID).toBe("required");
    expect(errors.titleTemplate).toBe("required");
    expect(errors.automationRules).toBe("bytes32");
    expect(errors.quorumBps).toBe("bps");
    expect(errors.jurorsMin).toBe("jurorsExceedPanel");
  });

  it("refuses to build JSON while invalid", () => {
    expect(() => buildValuableActionParamsJson({ ...filled(), titleTemplate: "" })).toThrow();
  });
});

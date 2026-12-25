import { describe, expect, it } from "vitest";

import { getI18n } from "../../../../lib/i18n";
import { accountNotInUse } from "../../../../lib/i18n-write-surface";
import { CommunityIdMismatchError } from "../../../../lib/deploy/community-binding";
import { describeDeployError } from "../../../../lib/deploy/describe-deploy-error";

const BYTECODE = `0x${"60806040".repeat(400)}`;

const gasDump = `The contract function "deployLayer" reverted with the following reason: RPC 0x14a34 Custom eth_sendRawTransaction: gas limit too high Contract Call: address: 0x8e5ee579484ac74d18C69309978F6Cbd697D2ab function: deployLayer(uint256 communityId, bytes engagementsCreationCode) args: (13, ${BYTECODE}) sender: 0x640DB3c444f30ecF506A2Af2F2D1A81FbcC90f8f Docs: https://viem.sh/docs/contract/writeContract Version: viem@2.43.1`;

describe("describeDeployError", () => {
  it.each([
    [gasDump, "gasLimit"],
    ["User rejected the request. Details: MetaMask Tx Signature: User denied transaction signature.", "userRejected"],
    ["The user rejected the request.", "userRejected"],
    ["insufficient funds for gas * price + value", "insufficientFunds"],
    ["nonce too low: next nonce 5, tx nonce 4", "nonce"],
    ["replacement transaction underpriced", "nonce"],
    ['The current chain of the wallet (id: 1) does not match the target chain for the transaction (id: 84532)', "chainMismatch"],
    ["Your wallet is on another network. Switch to Base Sepolia and try again; nothing was sent.", "chainMismatch"],
    [new CommunityIdMismatchError("WorkOffers belongs to community 5").message, "communityIdTaken"],
    ["The node of Base Sepolia did not serve the events of this search. Set NEXT_PUBLIC_RPC_BASE_SEPOLIA to a node that accepts eth_getLogs over 10,000 blocks. Answer of the node: query exceeds max range", "chainEvents"],
    ["something unexpected " + BYTECODE, "generic"],
  ])("maps %#", (raw, key) => {
    expect(describeDeployError(raw).key).toBe(key);
  });

  it.each(["es", "en"] as const)("names the account to select and says that nothing was sent (%s, SHI-353)", (language) => {
    const account = "0x00000000000000000000000000000000000000A1";
    const described = describeDeployError(accountNotInUse(account, language));
    expect(described).toMatchObject({ key: "otherAccount", account });
    const { errors, resume } = getI18n(language).wizard;
    expect(errors.otherAccount).toContain("{account}");
    expect(errors.otherAccount).toContain(resume);
    expect(errors.otherAccount).toMatch(/no se envio nada|nothing was sent/);
  });

  it("accepts Error objects and reads the cause chain", () => {
    const inner = new Error("RPC Custom eth_sendRawTransaction: gas limit too high");
    const outer = new Error("The contract function reverted", { cause: inner });
    expect(describeDeployError(outer).key).toBe("gasLimit");
  });

  it("never exposes call arguments or long hex in the detail", () => {
    const { detail } = describeDeployError(gasDump);
    expect(detail).not.toMatch(/CreationCode/);
    expect(detail).not.toMatch(/0x[0-9a-fA-F]{80,}/);
    expect(detail.length).toBeLessThanOrEqual(600);
    expect(detail).toMatch(/gas limit too high/);
  });

  it("SHI-337: tells in both languages to resume first and start over only if it repeats, without claiming that nothing ever moved", () => {
    for (const language of ["es", "en"] as const) {
      const { errors, startOver, resume } = getI18n(language).wizard;
      expect(errors.communityIdTaken).toContain(startOver);
      expect(errors.communityIdTaken.indexOf(resume)).toBeGreaterThan(-1);
      expect(errors.communityIdTaken.indexOf(resume)).toBeLessThan(errors.communityIdTaken.indexOf(startOver));
      expect(errors.communityIdTaken).toMatch(/este intento|this attempt/i);
      expect(errors.communityIdTaken).not.toMatch(/antes de darles|before giving them/);
    }
  });
});

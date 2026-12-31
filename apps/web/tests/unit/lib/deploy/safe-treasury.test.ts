import { describe, expect, it } from "vitest";
import { encodePacked, getAddress, keccak256 } from "viem";

import {
  assertSafeFlowChainAllowed,
  buildSetupData,
  loadSafeConstants,
  predictSafeAddress,
  preValidatedSignature,
  treasurySaltNonce,
} from "../../../../lib/deploy/safe-treasury";

const OWNER = "0x1111111111111111111111111111111111111111";
const HANDLER = "0x54e86d004d71a8D2112ec75FaCE57D730b0433F3";

// Values produced by scripts/hardhat/safe-provisioning.ts (ethers) for the same inputs: the wizard (viem) must agree byte for byte.
const HARDHAT_SALT_7 = 90122379084626659675134497414445090168908096398347795406759411840779424631368n;
/** The second attempt of community 7. */
const HARDHAT_SALT_7_AGAIN = 33719820203213402969102211636819651367699462500720169736764554562812831070309n;
const HARDHAT_SETUP =
  "0xb63e800d000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014000000000000000000000000054e86d004d71a8d2112ec75face57d730b0433f3000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000000";
const HARDHAT_SIGNATURE = "0x0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000000001";

describe("wizard Safe helpers mirror the Hardhat provisioning (SHI-245)", () => {
  it("derives the same salt nonce, setup data and pre-validated signature", () => {
    expect(treasurySaltNonce(7)).toBe(HARDHAT_SALT_7);
    expect(treasurySaltNonce(7, 1)).toBe(HARDHAT_SALT_7_AGAIN);
    expect(buildSetupData([OWNER], 1, HANDLER)).toBe(HARDHAT_SETUP);
    expect(preValidatedSignature(OWNER)).toBe(HARDHAT_SIGNATURE);
  });

  it("predicts the CREATE2 address of the proxy from the factory's proxy creation code", async () => {
    const creationCode = "0x6080604052348015600f57600080fd5b50";
    const infra = {
      safeL2: "0xEdd160fEBBD92E350D4D398fb636302fccd67C7e" as const,
      safeProxyFactory: "0x14F2982D601c9458F93bd70B218933A6f8165e7b" as const,
      fallbackHandler: HANDLER as `0x${string}`,
    };
    const setup = buildSetupData([OWNER], 1, HANDLER);
    const nonce = treasurySaltNonce(7);
    const client = { readContract: async () => creationCode } as never;
    const salt = keccak256(encodePacked(["bytes32", "uint256"], [keccak256(setup), nonce]));
    const initHash = keccak256(encodePacked(["bytes", "uint256"], [creationCode, BigInt(infra.safeL2)]));
    const expected = getAddress(
      `0x${keccak256(encodePacked(["bytes1", "address", "bytes32", "bytes32"], ["0xff", infra.safeProxyFactory, salt, initHash])).slice(-40)}`,
    );
    expect(await predictSafeAddress(client, infra, setup, nonce)).toBe(expected);
  });

  it("loads the canonical constants of Base Sepolia and refuses Base mainnet for the unaudited flow (never 8453)", () => {
    const sepolia = loadSafeConstants(84532);
    expect(sepolia.safeL2).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(sepolia.codeHashes.safeL2).toMatch(/^0x[0-9a-f]{64}$/);
    expect(() => assertSafeFlowChainAllowed(8453)).toThrow(/8453|mainnet|audit/i);
    expect(() => assertSafeFlowChainAllowed(84532)).not.toThrow();
    expect(() => assertSafeFlowChainAllowed(31337)).not.toThrow();
  });
});

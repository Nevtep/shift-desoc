import { expect } from "chai";
import hre from "hardhat";
import {
  SafeInfra,
  assertSafeConfig,
  buildSetupData,
  loadSafeConstants,
  predictSafeAddress,
  provisionTreasurySafe,
  treasurySaltNonce,
} from "../../scripts/hardhat/safe-provisioning";

const { ethers } = hre;

// Real Safe v1.5.0 contracts, compiled artifacts shipped by the npm package (test-only dependency).
const ART = "@safe-global/safe-smart-account/build/artifacts/contracts";
async function deployFromArtifact(rel: string, signer: any) {
  const art = require(`${ART}/${rel}`);
  const factory = new ethers.ContractFactory(art.abi, art.bytecode, signer);
  const c = await factory.deploy();
  await c.waitForDeployment();
  return c.getAddress();
}

describe("Safe provisioning library (SHI-245)", function () {
  this.timeout(300_000);

  async function infra(): Promise<{ infra: SafeInfra; signer: any; other: any }> {
    const [signer, other] = await ethers.getSigners();
    return {
      signer,
      other,
      infra: {
        safeL2: await deployFromArtifact("SafeL2.sol/SafeL2.json", signer),
        safeProxyFactory: await deployFromArtifact("proxies/SafeProxyFactory.sol/SafeProxyFactory.json", signer),
        compatibilityFallbackHandler: await deployFromArtifact("handler/CompatibilityFallbackHandler.sol/CompatibilityFallbackHandler.json", signer),
      },
    };
  }

  it("reads the canonical constants for Base Sepolia and rejects unknown chains", () => {
    const c = loadSafeConstants(84532);
    expect(c.safeL2).to.match(/^0x[0-9a-fA-F]{40}$/);
    expect(c.codeHashes.safeL2).to.match(/^0x[0-9a-f]{64}$/);
    expect(() => loadSafeConstants(31337)).to.throw(/No canonical Safe/);
  });

  it("derives a stable salt per community", () => {
    expect(treasurySaltNonce(1)).to.equal(treasurySaltNonce(1n));
    expect(treasurySaltNonce(1)).to.not.equal(treasurySaltNonce(2));
  });

  it("creates the Safe at the predicted address and a rerun creates nothing", async () => {
    const { infra: i, signer } = await infra();
    const owner = await signer.getAddress();
    const setup = buildSetupData([owner], 1, i.compatibilityFallbackHandler);
    const predicted = await predictSafeAddress(ethers.provider, i, setup, treasurySaltNonce(7));

    const first = await provisionTreasurySafe({ signer, infra: i, communityId: 7, owners: [owner], threshold: 1 });
    expect(first).to.deep.equal({ safe: predicted, created: true });

    const nonceBefore = await ethers.provider.getTransactionCount(owner);
    const again = await provisionTreasurySafe({ signer, infra: i, communityId: 7, owners: [owner], threshold: 1 });
    expect(again).to.deep.equal({ safe: predicted, created: false });
    expect(await ethers.provider.getTransactionCount(owner), "rerun sends no transaction").to.equal(nonceBefore);
  });

  it("fails when the predicted address already holds a Safe with another owner set", async () => {
    const { infra: i, signer, other } = await infra();
    const owner = await signer.getAddress();
    const hostile = buildSetupData([other.address], 1, i.compatibilityFallbackHandler);
    // an attacker deploys at the SAME nonce but with a different initializer: it lands at a different address,
    // so we simulate the pre-deployment by creating the victim address with the wrong owners via the same salt+setup
    const victimSetup = buildSetupData([owner], 1, i.compatibilityFallbackHandler);
    const victim = await predictSafeAddress(ethers.provider, i, victimSetup, treasurySaltNonce(9));
    await provisionTreasurySafe({ signer, infra: i, communityId: 9, owners: [owner], threshold: 1 });
    // same address, but we now expect a different configuration: assertSafeConfig must reject it
    let error: unknown;
    try {
      await assertSafeConfig(ethers.provider, victim, {
        singleton: i.safeL2,
        owners: [other.address],
        threshold: 1,
        fallbackHandler: i.compatibilityFallbackHandler,
      });
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/owners mismatch/);
    expect(hostile).to.not.equal(victimSetup);
  });

  it("detects a wrong threshold, singleton and an unexpected guard", async () => {
    const { infra: i, signer } = await infra();
    const owner = await signer.getAddress();
    const { safe } = await provisionTreasurySafe({ signer, infra: i, communityId: 11, owners: [owner], threshold: 1 });
    const base = { singleton: i.safeL2, owners: [owner], threshold: 1, fallbackHandler: i.compatibilityFallbackHandler };
    await assertSafeConfig(ethers.provider, safe, { ...base, guard: ethers.ZeroAddress, moduleGuard: ethers.ZeroAddress, noModules: true });
    for (const [bad, re] of [
      [{ ...base, threshold: 2 }, /threshold/],
      [{ ...base, singleton: owner }, /singleton/],
      [{ ...base, guard: owner }, /guard mismatch/],
    ] as const) {
      let error: unknown;
      try {
        await assertSafeConfig(ethers.provider, safe, bad as any);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(re);
    }
  });
});

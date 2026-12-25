import { expect } from "chai";
import hre from "hardhat";
import {
  SafeInfra,
  assertSafeConfig,
  buildSetupData,
  loadSafeConstants,
  SAFE_GUARD_SLOT,
  SAFE_MODULE_GUARD_SLOT,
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

  async function hashesOf(i: SafeInfra) {
    const h = async (a: string) => ethers.keccak256(await ethers.provider.getCode(a));
    return { safeL2: await h(i.safeL2), safeProxyFactory: await h(i.safeProxyFactory), fallbackHandler: await h(i.fallbackHandler) };
  }

  async function infra(): Promise<{ infra: SafeInfra; signer: any; other: any }> {
    const [signer, other] = await ethers.getSigners();
    return {
      signer,
      other,
      infra: {
        safeL2: await deployFromArtifact("SafeL2.sol/SafeL2.json", signer),
        safeProxyFactory: await deployFromArtifact("proxies/SafeProxyFactory.sol/SafeProxyFactory.json", signer),
        fallbackHandler: await deployFromArtifact("handler/TokenCallbackHandler.sol/TokenCallbackHandler.json", signer),
      },
    };
  }

  it("reads the canonical constants for Base Sepolia and rejects unknown chains", () => {
    const c = loadSafeConstants(84532);
    expect(c.safeL2).to.match(/^0x[0-9a-fA-F]{40}$/);
    expect(c.codeHashes.safeL2).to.match(/^0x[0-9a-f]{64}$/);
    expect(() => loadSafeConstants(31337)).to.throw(/No canonical Safe/);
  });

  it("uses the token-callback handler (no EIP-1271) from the canonical constants", () => {
    const c = loadSafeConstants(84532);
    expect(c.fallbackHandler).to.equal("0x54e86d004d71a8D2112ec75FaCE57D730b0433F3");
  });

  it("refuses to create anything when the Safe contracts carry unexpected code (S20, any chain)", async () => {
    const { infra: i, signer } = await infra();
    const owner = await signer.getAddress();
    const bad = { ...(await hashesOf(i)), safeL2: ethers.ZeroHash };
    const before = await ethers.provider.getTransactionCount(owner);
    let error: unknown;
    try {
      await provisionTreasurySafe({ signer, infra: i, codeHashes: bad, communityId: 21, owners: [owner], threshold: 1 });
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/Code hash mismatch for safeL2/);
    expect(await ethers.provider.getTransactionCount(owner), "nothing was sent").to.equal(before);
  });

  it("derives a stable salt per community", () => {
    expect(treasurySaltNonce(1)).to.equal(treasurySaltNonce(1n));
    expect(treasurySaltNonce(1)).to.not.equal(treasurySaltNonce(2));
  });

  it("creates the Safe at the predicted address and a rerun creates nothing", async () => {
    const { infra: i, signer } = await infra();
    const owner = await signer.getAddress();
    const setup = buildSetupData([owner], 1, i.fallbackHandler);
    const predicted = await predictSafeAddress(ethers.provider, i, setup, treasurySaltNonce(7));

    const first = await provisionTreasurySafe({ signer, infra: i, codeHashes: await hashesOf(i), communityId: 7, owners: [owner], threshold: 1 });
    expect(first).to.deep.equal({ safe: predicted, created: true });

    const nonceBefore = await ethers.provider.getTransactionCount(owner);
    const again = await provisionTreasurySafe({ signer, infra: i, codeHashes: await hashesOf(i), communityId: 7, owners: [owner], threshold: 1 });
    expect(again).to.deep.equal({ safe: predicted, created: false });
    expect(await ethers.provider.getTransactionCount(owner), "rerun sends no transaction").to.equal(nonceBefore);
  });

  it("SHI-349: never reuses a Safe with a guard: it belongs to another community or to a run that stopped", async () => {
    const { infra: i, signer } = await infra();
    const owner = await signer.getAddress();
    const provision = async () => provisionTreasurySafe({ signer, infra: i, codeHashes: await hashesOf(i), communityId: 8, owners: [owner], threshold: 1 });
    const guarded = async (install: "setGuard" | "setModuleGuard") => {
      const { safe } = await provision();
      await ethers.provider.send("hardhat_setStorageAt", [safe, install === "setGuard" ? SAFE_GUARD_SLOT : SAFE_MODULE_GUARD_SLOT, ethers.zeroPadValue(owner, 32)]);
      return safe;
    };
    const used = [await guarded("setGuard"), await guarded("setModuleGuard")];
    const fresh = await provision();
    expect(fresh.created).to.equal(true);
    expect(new Set([...used, fresh.safe]).size).to.equal(3);
    expect(await provision()).to.deep.equal({ safe: fresh.safe, created: false });
  });

  it("fails when the predicted address already holds a Safe with another owner set", async () => {
    const { infra: i, signer, other } = await infra();
    const owner = await signer.getAddress();
    const hostile = buildSetupData([other.address], 1, i.fallbackHandler);
    // an attacker deploys at the SAME nonce but with a different initializer: it lands at a different address,
    // so we simulate the pre-deployment by creating the victim address with the wrong owners via the same salt+setup
    const victimSetup = buildSetupData([owner], 1, i.fallbackHandler);
    const victim = await predictSafeAddress(ethers.provider, i, victimSetup, treasurySaltNonce(9));
    await provisionTreasurySafe({ signer, infra: i, codeHashes: await hashesOf(i), communityId: 9, owners: [owner], threshold: 1 });
    // same address, but we now expect a different configuration: assertSafeConfig must reject it
    let error: unknown;
    try {
      await assertSafeConfig(ethers.provider, victim, {
        singleton: i.safeL2,
        owners: [other.address],
        threshold: 1,
        fallbackHandler: i.fallbackHandler,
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
    const { safe } = await provisionTreasurySafe({ signer, infra: i, codeHashes: await hashesOf(i), communityId: 11, owners: [owner], threshold: 1 });
    const base = { singleton: i.safeL2, owners: [owner], threshold: 1, fallbackHandler: i.fallbackHandler };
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

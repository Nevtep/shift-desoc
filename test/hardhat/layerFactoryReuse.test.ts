import { expect } from "chai";
import hre from "hardhat";
import { REPLACEABLE_INFRA, ReplaceableInfra, readHandoffHelper, replaceOutdatedInfra } from "../../scripts/hardhat/community-deploy-lib";
import { runsCompiledCode } from "../../scripts/hardhat/compiled-code";

/** Same code compiled from sources with other comments or names: only the metadata hash changes. */
const withOtherMetadata = (code: string) =>
  code.replace(/(a264697066735822)1220[0-9a-f]{64}(64736f6c6343)/g, (_m, head, tail) => `${head}1220${"ab".repeat(32)}${tail}`);

describe("Reusing the recorded shared infra (SHI-337, SHI-443)", function () {
  this.timeout(300_000);

  const { ethers } = hre;
  const codeOf = (address: string) => ethers.provider.getCode(address);
  const setCode = (address: string, code: string) => ethers.provider.send("hardhat_setCode", [address, code]);
  const sent = async () => ethers.provider.getTransactionCount((await ethers.getSigners())[0].address);

  async function deployAll(): Promise<ReplaceableInfra> {
    const out: Record<string, string> = {};
    for (const [key, name] of Object.entries(REPLACEABLE_INFRA)) {
      out[key] = await (await (await ethers.getContractFactory(name)).deploy()).getAddress();
    }
    return out as ReplaceableInfra;
  }

  it("keeps the contracts that run today's code, also when only the metadata differs", async function () {
    const recorded = await deployAll();
    const code = await codeOf(recorded.coordinationLayerFactory);
    const other = withOtherMetadata(code);
    expect(other).to.not.equal(code);
    await setCode(recorded.coordinationLayerFactory, other);
    const before = await sent();
    expect(await replaceOutdatedInfra(recorded)).to.deep.equal({ addresses: recorded, replaced: [] });
    expect(await sent()).to.equal(before);
  });

  for (const [key, name] of Object.entries(REPLACEABLE_INFRA) as Array<[keyof ReplaceableInfra, string]>) {
    it(`replaces only an outdated ${name}`, async function () {
      const recorded = await deployAll();
      const code = await codeOf(recorded[key]);
      // Another selector in the dispatcher, as a factory from before a signature change has.
      const at = code.indexOf("63", 40) + 2;
      await setCode(recorded[key], code.slice(0, at) + (code.slice(at, at + 8) === "deadbeef" ? "feedbeef" : "deadbeef") + code.slice(at + 8));

      const result = await replaceOutdatedInfra(recorded);
      expect(result.replaced).to.deep.equal([key]);
      expect(result.addresses).to.deep.equal({ ...recorded, [key]: result.addresses[key] });
      expect(result.addresses[key]).to.not.equal(recorded[key]);
      expect(await runsCompiledCode(name, result.addresses[key])).to.equal(true);
    });
  }

  it("replaces the coordinator when only its SafeHandoffHelper is outdated", async function () {
    const recorded = await deployAll();
    const helper = await readHandoffHelper(recorded.bootstrapCoordinator);
    await setCode(helper, (await codeOf(helper)).replace("6080", "6081"));
    const { replaced, addresses } = await replaceOutdatedInfra(recorded);
    expect(replaced).to.deep.equal(["bootstrapCoordinator"]);
    expect(await runsCompiledCode("SafeHandoffHelper", await readHandoffHelper(addresses.bootstrapCoordinator))).to.equal(true);
  });

  it("does not count immutable values as a difference, only the code around them", async function () {
    const [signer] = await ethers.getSigners();
    const registry = await (await ethers.getContractFactory("CommunityRegistry")).deploy(signer.address);
    const address = await registry.getAddress();
    const code = await codeOf(address);
    expect(code).to.not.equal((await hre.artifacts.readArtifact("CommunityRegistry")).deployedBytecode);
    expect(await runsCompiledCode("CommunityRegistry", address)).to.equal(true);
    await setCode(address, code.replace("6080", "6081"));
    expect(await runsCompiledCode("CommunityRegistry", address)).to.equal(false);
    expect(await runsCompiledCode("CommunityRegistry", signer.address)).to.equal(false);
  });
});

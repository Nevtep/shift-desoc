/**
 * Local redeploy rehearsal: runs the same lib functions, in the same order, as the real
 * `deploy:base-sepolia` pipeline (shared infra -> community stack with Safe + guard -> role wiring and
 * governance handoff -> VERIFY) on the in-process Hardhat network, then asserts the post-deploy invariants
 * and prints a gas report per phase and per transaction target.
 *
 *   npx hardhat run scripts/hardhat/rehearse-redeploy.ts --network hardhat
 *
 * Safe v1.5.0 is not deployed on the in-process network, so the canonical contracts are deployed from the
 * `@safe-global/safe-smart-account` build artifacts (fork-free) and passed as `config.safeInfra`, exactly like
 * test/hardhat/communityDeploySafe.test.ts. Everything else is the production code path.
 *
 * Env: REHEARSAL_OUT (optional path) receives the JSON report. No secrets are read.
 */
import fs from "node:fs";
import hre from "hardhat";
import { deployStableToken } from "./local-stable-token";
import { deployMockVrfWrapper } from "./local-vrf-wrapper";
import {
  CommunityDeployConfig,
  CommunityStackAddresses,
  defaultCommunityDeployConfig,
  deploySharedInfraIfMissing,
  loadDeploymentFile,
  saveDeploymentFile,
  deployCommunityStack,
  resolveTreasuryGuardians,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "./community-deploy-lib";
import { communityConfigFromEnv } from "./env-config";
import { SafeInfra } from "./safe-provisioning";
import { roleWiringPlan } from "./access-matrix";
import { Roles } from "../roles";

const { ethers, network } = hre;
const SAFE_ART = "@safe-global/safe-smart-account/build/artifacts/contracts";
const SAFE_GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const FOUNDER_TOKENS = 1_000n * 10n ** 18n;
const PAUSABLE_MODULES = [
  "cohortRegistry",
  "commerceDisputes",
  "investmentCohortManager",
  "housingManager",
  "marketplace",
  "revenueRouter",
  "treasuryAdapter",
  "storeCatalog",
  "workOffers",
  "treasuryGuard",
];

type Phase = { name: string; script: string; fromBlock: number; toBlock: number };
type Check = { name: string; ok: boolean; detail?: string };

async function deployFromArtifact(rel: string, signer: any): Promise<string> {
  const art = require(`${SAFE_ART}/${rel}`);
  const contract = await new ethers.ContractFactory(art.abi, art.bytecode, signer).deploy();
  await contract.waitForDeployment();
  return contract.getAddress();
}

async function selectorNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const fqn of await hre.artifacts.getAllFullyQualifiedNames()) {
    const artifact = await hre.artifacts.readArtifact(fqn);
    const iface = new ethers.Interface(artifact.abi);
    for (const fragment of iface.fragments) {
      if (fragment.type !== "function") continue;
      const fn = fragment as import("ethers").FunctionFragment;
      if (!names.has(fn.selector)) names.set(fn.selector, fn.name);
    }
  }
  return names;
}

async function main() {
  if (network.name !== "hardhat") throw new Error("rehearse-redeploy.ts only runs on --network hardhat");
  const [deployer, founder, third] = await ethers.getSigners();
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

  // Fork-free Safe v1.5.0 infrastructure (the canonical deployment does not exist on the in-process network).
  const raw: SafeInfra = {
    safeL2: await deployFromArtifact("SafeL2.sol/SafeL2.json", deployer),
    safeProxyFactory: await deployFromArtifact("proxies/SafeProxyFactory.sol/SafeProxyFactory.json", deployer),
    fallbackHandler: await deployFromArtifact("handler/TokenCallbackHandler.sol/TokenCallbackHandler.json", deployer),
  };
  const hashOf = async (address: string) => ethers.keccak256(await ethers.provider.getCode(address));
  const safeInfra = {
    ...raw,
    codeHashes: {
      safeL2: await hashOf(raw.safeL2),
      safeProxyFactory: await hashOf(raw.safeProxyFactory),
      fallbackHandler: await hashOf(raw.fallbackHandler),
    },
  };
  const stable = await deployStableToken(deployer);
  const vrfWrapper = await deployMockVrfWrapper(deployer); // Chainlink has no Wrapper on the local chain

  // Same path as the real scripts: the environment goes through communityConfigFromEnv, and VERIFY reads
  // TREASURY_GUARDIANS / FOUNDER_ADDRESS from process.env. Two guardians exercise the multi-guardian case.
  const guardians = [founder.address, third.address];
  const env = {
    COMMUNITY_NAME: "Rehearsal Community",
    FOUNDER_ADDRESS: founder.address,
    TREASURY_GUARDIANS: guardians.join(","),
    TREASURY_STABLE_TOKEN: stable,
    SUPPORTED_TOKENS: stable,
    JURY_VRF_WRAPPER: vrfWrapper,
    JURY_VRF_CONFIRMATIONS: "30",
    INITIAL_MEMBERSHIP_TOKENS: FOUNDER_TOKENS.toString(), // > 0 => governance-managed (handoff to the Timelock)
  };
  Object.assign(process.env, env);
  const config: CommunityDeployConfig = {
    ...communityConfigFromEnv(defaultCommunityDeployConfig(deployer.address), env),
    safeInfra,
  };

  const phases: Phase[] = [];
  const span = async <T>(name: string, script: string, run: () => Promise<T>): Promise<T> => {
    const fromBlock = (await ethers.provider.getBlockNumber()) + 1;
    const result = await run();
    phases.push({ name, script, fromBlock, toBlock: await ethers.provider.getBlockNumber() });
    return result;
  };

  // 1. scripts/hardhat/deploy-shared-infra.ts
  const shared = await span("Shared infra", "deploy-shared-infra.ts", async () => {
    const infra = await deploySharedInfraIfMissing();
    // deploy-shared-infra.ts persists the record that deploy-community-stack.ts later reuses (no second deploy)
    const existing = loadDeploymentFile(network.name);
    saveDeploymentFile(
      {
        network: network.name,
        timestamp: new Date().toISOString(),
        deployer: deployer.address,
        communityId: existing?.communityId,
        addresses: { ...(existing?.addresses ?? {}), ...infra },
        configuration: existing?.configuration,
        startBlock: existing?.startBlock ?? (await ethers.provider.getBlockNumber()),
      },
      network.name,
    );
    return infra;
  });
  // 2. scripts/hardhat/deploy-community-stack.ts (Safe + guard + helper are provisioned inside)
  const { communityId, addresses } = await span("Community stack (+ Safe, guard, helper)", "deploy-community-stack.ts", () =>
    deployCommunityStack(config),
  );
  // 3. scripts/hardhat/post-deploy-role-wiring.ts (access matrix, guardians, governance handoff)
  const mode = await span("Role wiring + governance handoff", "post-deploy-role-wiring.ts", () =>
    wireCommunityRoles(communityId, addresses, config),
  );
  // 4. scripts/hardhat/verify-community-deployment.ts
  await span("VERIFY", "verify-community-deployment.ts", () =>
    verifyCommunityDeployment(communityId, addresses, deployer.address),
  );

  await assertInvariants(communityId, addresses, deployer.address, config, mode, check);
  const gas = await gasReport(phases, [shared as unknown as Record<string, string>, addresses as unknown as Record<string, string>], Object.keys(shared), raw);

  const failed = checks.filter((c) => !c.ok);
  const report = { communityId, mode, checks, gas };
  if (process.env.REHEARSAL_OUT) fs.writeFileSync(process.env.REHEARSAL_OUT, JSON.stringify(report, null, 2));
  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  console.log(JSON.stringify({ phases: gas.phases, totalGas: gas.totalGas }, null, 2));
  if (failed.length > 0) throw new Error(`${failed.length} rehearsal checks failed`);
  console.log(`Rehearsal OK: communityId=${communityId}, authority=${mode}, total gas=${gas.totalGas}`);
}

async function assertInvariants(
  communityId: number,
  a: CommunityStackAddresses,
  deployer: string,
  config: CommunityDeployConfig,
  mode: string,
  check: (name: string, ok: boolean, detail?: string) => void,
) {
  const eq = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();
  check("authority mode is governance-managed", mode === "governance-managed", mode);

  // Treasury is a Safe owned by the Timelock, threshold 1, guard + module guard installed, no modules
  const safe = new ethers.Contract(
    a.treasurySafe!,
    [
      "function getOwners() view returns (address[])",
      "function getThreshold() view returns (uint256)",
      "function getStorageAt(uint256,uint256) view returns (bytes)",
      "function getModulesPaginated(address,uint256) view returns (address[],address)",
    ],
    ethers.provider,
  );
  const owners: string[] = await safe.getOwners();
  check("Safe owners == [Timelock]", owners.length === 1 && eq(owners[0], a.timelock), owners.join(","));
  check("Safe threshold == 1", (await safe.getThreshold()) === 1n);
  const guardSlot = ethers.getAddress("0x" + (await safe.getStorageAt(SAFE_GUARD_SLOT, 1)).slice(-40));
  check("Safe transaction guard == TreasuryPolicyGuard", eq(guardSlot, a.treasuryGuard!));
  const [modules] = await safe.getModulesPaginated("0x0000000000000000000000000000000000000001", 10);
  check("Safe has no modules", modules.length === 0);

  // Authority lifecycle: deployer lost ADMIN / guardian / registry admin; Timelock holds them
  const accessManager = await ethers.getContractAt("ShiftAccessManager", a.accessManager);
  const adminRole = await accessManager.ADMIN_ROLE();
  const [deployerAdmin] = await accessManager.hasRole(adminRole, deployer);
  const [timelockAdmin] = await accessManager.hasRole(adminRole, a.timelock);
  check("deployer lost AccessManager ADMIN", deployerAdmin === false);
  check("Timelock holds AccessManager ADMIN", timelockAdmin === true);
  const [deployerGuardian] = await accessManager.hasRole(Roles.TREASURY_GUARDIAN_ROLE, deployer);
  check("deployer holds no TREASURY_GUARDIAN_ROLE", deployerGuardian === false);
  const [deployerApprover] = await accessManager.hasRole(16n, deployer);
  check("deployer holds no CREDENTIAL_MANAGER_APPROVER_ROLE", deployerApprover === false);
  for (const guardian of resolveTreasuryGuardians(config)) {
    const [held] = await accessManager.hasRole(Roles.TREASURY_GUARDIAN_ROLE, guardian);
    check(`guardian ${guardian} holds TREASURY_GUARDIAN_ROLE`, held === true);
  }
  const registry = await ethers.getContractAt("CommunityRegistry", a.communityRegistry);
  check("deployer lost registry admin", (await registry.communityAdmins(communityId, deployer)) === false);
  check("Timelock is the only registry admin", (await registry.communityAdmins(communityId, a.timelock)) === true && (await registry.communityAdminCount(communityId)) === 1n);
  const credentials = await ethers.getContractAt("CredentialManager", a.credentialManager);
  const course = await credentials.getCourse(await credentials.MEMBER_COURSE());
  check("community-member course verifier rotated to the Timelock", eq(course.verifier, a.timelock));

  // Every access-matrix row applied
  const plan = roleWiringPlan(a as unknown as Record<string, string | undefined>, adminRole);
  let rows = 0;
  const wrong: string[] = [];
  for (const step of plan) {
    for (const signature of step.signatures) {
      const selector = ethers.id(signature).slice(0, 10);
      const role = await accessManager.getTargetFunctionRole(step.target, selector);
      rows++;
      if (role !== step.role) wrong.push(`${step.targetKey}.${signature}`);
    }
  }
  check(`access matrix: ${rows} selector rows carry the expected role`, wrong.length === 0, wrong.slice(0, 5).join(","));

  // Treasury wiring: reserve-only token, router, cohort, marketplace, housing
  const modulesOf = await registry.getCommunityModules(communityId);
  check("registry treasuryVault == Safe", eq(modulesOf.treasuryVault, a.treasurySafe!));
  const router = await ethers.getContractAt("RevenueRouter", a.revenueRouter);
  check("RevenueRouter treasury == Safe", eq(await router.communityTreasuries(), a.treasurySafe!));
  const adapter = await ethers.getContractAt("TreasuryAdapter", a.treasuryAdapter);
  check("TreasuryAdapter guard == TreasuryPolicyGuard", eq(await adapter.guard(), a.treasuryGuard!));
  const cohort = await ethers.getContractAt("CohortRegistry", a.cohortRegistry);
  check("CohortRegistry reads ParamController", eq(await cohort.paramController(), a.paramController));
  const housing = await ethers.getContractAt("HousingManager", a.housingManager);
  check("HousingManager treasury == Safe", eq(await housing.communityTreasury(), a.treasurySafe!));
  const marketplace = await ethers.getContractAt("Marketplace", a.marketplace);
  const catalog = await ethers.getContractAt("StoreCatalog", a.storeCatalog);
  check("Store catalog active for the community", (await catalog.communityActive()) === true);
  check("Housing is a stock provider of the store", (await catalog.stockProviders(a.housingManager)) === true);
  check("RevenueRouter supports USDC", (await router.supportedTokens(await marketplace.usdc())) === true);
  // SHI-333 investor wiring: the registry pays and records only through the exact router and cohort manager it stores.
  check("CohortRegistry router == RevenueRouter", eq(await cohort.revenueRouter(), a.revenueRouter));
  check("CohortRegistry cohort manager == InvestmentCohortManager", eq(await cohort.cohortManager(), a.investmentCohortManager));
  check("CohortRegistry investor approval == InvestorApproval", eq(await cohort.investorApproval(), a.investorApproval));
  check("Marketplace investor approval == InvestorApproval", eq(await marketplace.investorApproval(), a.investorApproval));
  check("Marketplace router == RevenueRouter", eq(await marketplace.revenueRouter(), a.revenueRouter));
  check(
    "Marketplace holds INVESTOR_APPROVAL_OBJECTION_ROLE",
    (await accessManager.hasRole(Roles.INVESTOR_APPROVAL_OBJECTION_ROLE, a.marketplace))[0] === true,
  );
  const disputes = await ethers.getContractAt("CommerceDisputes", a.commerceDisputes);
  check("CommerceDisputes receiver == Marketplace", eq(await disputes.disputeReceiver(), a.marketplace));
  check(
    "MembershipInvites registered as an extension module",
    eq(await registry.extensionModules(communityId, ethers.id("membershipInvites")), a.membershipInvites),
  );
  check(
    "MembershipInvites holds CREDENTIAL_MANAGER_APPROVER_ROLE",
    (await accessManager.hasRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, a.membershipInvites))[0] === true,
  );
  // SHI-337 work offers: found by its extension key, and the treasury may publish through its adapter.
  const offers = await ethers.getContractAt("WorkOffers", a.workOffers);
  check("WorkOffers registered as an extension module", eq(await registry.extensionModules(communityId, ethers.id("workOffers")), a.workOffers));
  check(
    "TreasuryAdapter allows WorkOffers.publish",
    (await adapter.callAllowed(a.workOffers, offers.interface.getFunction("publish")!.selector)) === true,
  );
  check(
    "TreasuryAdapter allows RevenueRouter.withdrawTreasury",
    (await adapter.callAllowed(a.revenueRouter, router.interface.getFunction("withdrawTreasury")!.selector)) === true,
  );
  // SHI-348 jury numbers: the provider in use, over the configured Wrapper, each side holding only its role.
  const engagements = await ethers.getContractAt("Engagements", a.engagements);
  const randomness = await ethers.getContractAt("JuryRandomness", a.juryRandomness);
  check("Engagements draws its juries with JuryRandomness", eq(await engagements.juryRandomness(), a.juryRandomness));
  check("JuryRandomness answers to the community AccessManager", eq(await randomness.authority(), a.accessManager));
  check("JuryRandomness uses the configured VRF wrapper", eq(await randomness.wrapper(), config.juryVrfWrapper!));
  check("JuryRandomness waits the configured confirmations", Number(await randomness.confirmations()) === config.juryVrfConfirmations);
  const holders: Array<[string, bigint, string]> = [
    ["JURY_RANDOMNESS_CALLER_ROLE", Roles.JURY_RANDOMNESS_CALLER_ROLE, a.engagements],
    ["ENGAGEMENTS_JURY_ASSIGNER_ROLE", Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, a.juryRandomness],
  ];
  for (const [name, role, holder] of holders) {
    const granted = (await accessManager.queryFilter(accessManager.filters.RoleGranted(role))).map((e: any) => e.args.account as string);
    check(`${name} was granted once, to its module`, granted.length === 1 && eq(granted[0], holder), granted.join(","));
  }
  const guard = await ethers.getContractAt("TreasuryPolicyGuard", a.treasuryGuard!);
  check("guard bound to the Timelock", eq(await guard.timelock(), a.timelock));

  // Pause switches exist and are callable only through the matrix role; nothing is paused after deploy
  for (const key of PAUSABLE_MODULES) {
    const target = (a as any)[key] as string;
    // OZ Pausable modules expose paused(); the guard's time-boxed pause exposes pausedUntil (0 = never paused).
    const isGuard = key === "treasuryGuard";
    const c = new ethers.Contract(target, ["function paused() view returns (bool)", "function pausedUntil() view returns (uint256)"], ethers.provider);
    const unpaused = isGuard ? (await c.pausedUntil()) === 0n : (await c.paused()) === false;
    const role = await accessManager.getTargetFunctionRole(target, ethers.id("unpause()").slice(0, 10));
    check(`${key}: pause switch present, unpaused, gated`, unpaused && role === adminRole, `unpause role=${role} (ADMIN=${adminRole})`);
  }
}

async function gasReport(phases: Phase[], addressBooks: Array<Record<string, string>>, sharedKeys: string[], safeInfra: SafeInfra) {
  const names = new Map<string, string>();
  for (const book of addressBooks) for (const [key, value] of Object.entries(book)) if (typeof value === "string" && value.startsWith("0x")) names.set(value.toLowerCase(), key);
  for (const [key, value] of Object.entries(safeInfra)) names.set(value.toLowerCase(), key);
  const selectors = await selectorNames();
  const shared = new Set(sharedKeys);
  let totalGas = 0n;
  let excludedGas = 0n;
  const out: Array<{
    phase: string;
    script: string;
    txCount: number;
    gas: string;
    excludedGas: string;
    byTarget: Array<{ label: string; txCount: number; gas: string }>;
  }> = [];
  for (const phase of phases) {
    const byLabel = new Map<string, { txCount: number; gas: bigint }>();
    let phaseGas = 0n;
    let phaseExcluded = 0n;
    let txCount = 0;
    for (let n = phase.fromBlock; n <= phase.toBlock; n++) {
      const block = await ethers.provider.getBlock(n, true);
      for (const tx of block?.prefetchedTransactions ?? []) {
        const receipt = await ethers.provider.getTransactionReceipt(tx.hash);
        if (!receipt) continue;
        const target = tx.to ? names.get(tx.to.toLowerCase()) : names.get((receipt.contractAddress ?? "").toLowerCase());
        const label = tx.to
          ? `${target ?? tx.to}.${selectors.get(tx.data.slice(0, 10)) ?? tx.data.slice(0, 10)}()`
          : `deploy ${target ?? "contract"}`;
        // In-process Hardhat never reuses shared infra, so deployCommunityStack redeploys it. On a real network the
        // record written by deploy-shared-infra.ts is reused, so these transactions do not happen there.
        const redundantShared =
          phase.script === "deploy-community-stack.ts" &&
          ((!tx.to && target !== undefined && shared.has(target)) || label === "paramController.setCommunityRegistry()");
        if (redundantShared) {
          phaseExcluded += receipt.gasUsed;
          continue;
        }
        const slot = byLabel.get(label) ?? { txCount: 0, gas: 0n };
        slot.txCount += 1;
        slot.gas += receipt.gasUsed;
        byLabel.set(label, slot);
        phaseGas += receipt.gasUsed;
        txCount += 1;
      }
    }
    totalGas += phaseGas;
    excludedGas += phaseExcluded;
    out.push({
      phase: phase.name,
      script: phase.script,
      txCount,
      gas: phaseGas.toString(),
      excludedGas: phaseExcluded.toString(),
      byTarget: [...byLabel.entries()]
        .sort((x, y) => (y[1].gas > x[1].gas ? 1 : -1))
        .map(([label, v]) => ({ label, txCount: v.txCount, gas: v.gas.toString() })),
    });
  }
  return { phases: out, totalGas: totalGas.toString(), excludedRedundantSharedRedeployGas: excludedGas.toString() };
}

main().catch((error) => {
  console.error("rehearse-redeploy failed", error);
  process.exitCode = 1;
});

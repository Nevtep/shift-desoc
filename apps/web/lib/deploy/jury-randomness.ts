import { toFunctionSelector, type Address, type PublicClient } from "viem";

import { accessRoleId } from "./access-matrix";
import { ENGAGEMENTS_ABI, JURY_RANDOMNESS_ABI, SHIFT_ACCESS_MANAGER_ABI } from "./compiled-abis";
import { getWizardPrereqsI18n } from "./i18n-wizard-prereqs";
import juryVrf from "./jury-vrf.json";
import type { RoleGrants } from "./role-history";
import { readProblem, steadyClient } from "./steady-client";

export type JuryVrfNetwork = { name: string; wrapper: string; confirmations: number };

/** SHI-348: the Chainlink VRF settings of a chain; undefined when juries cannot be drawn there. */
export function juryVrfNetwork(chainId: number): JuryVrfNetwork | undefined {
  return (juryVrf.networks as Record<string, JuryVrfNetwork | undefined>)[String(chainId)];
}

/** Checked before anything is deployed: without a working wrapper no work could ever be submitted. */
export async function requireJuryVrfNetwork(client: Pick<PublicClient, "getBytecode">, chainId: number): Promise<JuryVrfNetwork> {
  const network = juryVrfNetwork(chainId);
  const text = getWizardPrereqsI18n().juryVrf;
  if (!network) throw new Error(text.missingWrapper(chainId));
  const code = await client.getBytecode({ address: network.wrapper as Address });
  if (!code || code === "0x") throw new Error(text.wrapperWithoutCode(network.wrapper));
  return network;
}

export type JuryRandomnessProblems = {
  /** Engagements, its provider and the community they belong to. */
  provider: string[];
  /** The Chainlink wrapper and the confirmations, against the settings of the chain. */
  network: string[];
  /** Roles 15, 23 and 24: exactly one holder each, and the functions of the last two. */
  roles: string[];
  /** Why some grants could not be read, so only these and the known accounts were checked for the roles. */
  historyGap?: string;
};

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Everything that has to hold for a community to draw its juries. A value that cannot be read is a problem.
 * JuryRandomness stores no community id: its AccessManager, of which each community has its own, proves where it belongs.
 */
export async function readJuryRandomnessProblems(
  source: PublicClient,
  o: {
    chainId: number;
    accessManager: Address;
    engagements: Address;
    /** The provider of this run. Without it, the one Engagements uses is checked. */
    juryRandomness?: Address;
    grants: RoleGrants;
    /** Accounts to check for the roles when the RPC does not serve every grant. */
    known: readonly (string | undefined)[];
  },
): Promise<JuryRandomnessProblems> {
  const client = steadyClient(source);
  const problems: JuryRandomnessProblems = { provider: [], network: [], roles: [], ...(o.grants.gap ? { historyGap: o.grants.gap } : {}) };
  const check = async (list: string[], what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      list.push(readProblem(what, error));
    }
  };

  let provider = o.juryRandomness;
  await check(problems.provider, "the provider of Engagements", async () => {
    const used = (await client.readContract({ address: o.engagements, abi: ENGAGEMENTS_ABI, functionName: "juryRandomness" })) as Address;
    if (same(used, ZERO_ADDRESS)) problems.provider.push("Engagements has no randomness provider, so no work can be submitted");
    else if (provider && !same(used, provider)) problems.provider.push(`Engagements uses ${used}, not ${provider}`);
    else provider = used;
  });
  if (!provider) {
    problems.network.push("there is no provider to read");
    problems.roles.push("there is no provider to read");
    return problems;
  }
  const jury = provider;
  const readJury = (functionName: string) => client.readContract({ address: jury, abi: JURY_RANDOMNESS_ABI, functionName });

  await check(problems.provider, "the authority of JuryRandomness", async () => {
    if (!same(await readJury("authority"), o.accessManager)) {
      problems.provider.push("JuryRandomness belongs to another community: its authority is not this AccessManager");
    }
  });

  const network = juryVrfNetwork(o.chainId);
  if (!network) problems.network.push(`network ${o.chainId} has no Chainlink VRF wrapper in the settings`);
  await check(problems.network, "the VRF wrapper", async () => {
    const wrapper = (await readJury("wrapper")) as Address;
    if (network && !same(wrapper, network.wrapper)) problems.network.push(`it uses the wrapper ${wrapper}, not ${network.wrapper}`);
    const code = await client.getBytecode({ address: wrapper });
    if (!code || code === "0x") problems.network.push(`the wrapper ${wrapper} has no contract code`);
  });
  await check(problems.network, "the confirmations", async () => {
    const confirmations = Number(await readJury("confirmations"));
    if (network && confirmations !== network.confirmations) {
      problems.network.push(`it waits ${confirmations} confirmations, not ${network.confirmations}`);
    }
  });

  const readAccess = (functionName: string, args: readonly unknown[]) =>
    client.readContract({ address: o.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName, args });
  const grants: Array<{ name: string; holder: Address; who: string; target?: Address; signature?: string }> = [
    // Engagements freezes and draws the jury in VerifierManager; its functions are read with the rest of the matrix
    { name: "VERIFIER_MANAGER_CALLER_ROLE", holder: o.engagements, who: "Engagements" },
    { name: "JURY_RANDOMNESS_CALLER_ROLE", holder: o.engagements, who: "Engagements", target: jury, signature: "request(uint256,uint256)" },
    { name: "ENGAGEMENTS_JURY_ASSIGNER_ROLE", holder: jury, who: "JuryRandomness", target: o.engagements, signature: "assignJury(uint256,uint256)" },
  ];
  const accounts = new Set(
    [...grants.flatMap((grant) => o.grants.accounts(accessRoleId(grant.name))), ...(o.grants.gap ? o.known : [])]
      .filter((account): account is string => Boolean(account) && !same(account, ZERO_ADDRESS))
      .map((account) => account.toLowerCase()),
  );
  for (const { name, holder, who, target, signature } of grants) {
    const role = accessRoleId(name);
    await check(problems.roles, name, async () => {
      if (target && signature && (await readAccess("getTargetFunctionRole", [target, toFunctionSelector(signature)])) !== role) {
        problems.roles.push(`${signature.split("(")[0]} is not bound to ${name}`);
      }
      const [since, delay] = (await readAccess("getAccess", [role, holder])) as readonly [number, number];
      if (Number(since) === 0) problems.roles.push(`${who} does not hold ${name}`);
      else if (Number(since) > Date.now() / 1000 + 60 || Number(delay) !== 0) problems.roles.push(`${who} holds ${name} with a delay`);
      const others = [...accounts].filter((account) => !same(account, holder));
      const held = await Promise.all(others.map(async (account) => ((await readAccess("getAccess", [role, account])) as readonly [number])[0]));
      // A grant that is not active yet counts too: it would become active after the handoff
      others.forEach((account, index) => {
        if (Number(held[index]) === 0) return;
        const revoke = `cast send ${o.accessManager} "revokeRole(uint64,address)" ${role} ${account}`;
        problems.roles.push(
          `${account} holds ${name}, which only ${who} may hold. ` +
            (name === "ENGAGEMENTS_JURY_ASSIGNER_ROLE"
              ? `If it is a replaced provider, wait until none of its requests is pending. Then revoke the role with: ${revoke}`
              : `Revoke it with: ${revoke}`),
        );
      });
    });
  }
  return problems;
}

/** True only when the code proves that this Engagements predates SHI-348 and draws its juries without a provider. */
export async function engagementsPredatesJuryRandomness(client: Pick<PublicClient, "getBytecode">, engagements: Address): Promise<boolean> {
  try {
    const code = await client.getBytecode({ address: engagements });
    return Boolean(code) && code !== "0x" && !code!.includes(toFunctionSelector("setJuryRandomness(address)").slice(2));
  } catch {
    return false;
  }
}

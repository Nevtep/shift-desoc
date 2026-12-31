import { zeroHash, type Address, type PublicClient } from "viem";

import { readOtherAuthorityHolders, type AuthorityPower } from "./authority-holders";
import { SHIFT_ACCESS_MANAGER_ABI, SHIFT_TIMELOCK_ABI } from "./compiled-abis";
import { readJuryRandomnessProblems, type JuryRandomnessProblems } from "./jury-randomness";
import { readRoleGrants, unreadHistory, type RoleGrants } from "./role-history";
import { listProblems, splitUnread } from "./steady-client";

type Split = ReturnType<typeof splitUnread>;
export type PowersOfOthers = { grants: RoleGrants; jury?: JuryRandomnessProblems; others: Split };

/**
 * What the wallet can still give up, and so what another holder would keep.
 * - `all`: it holds ADMIN_ROLE, so it can still solve everything.
 * - `timelock`: only the admin role of the timelock is left. Anything else, and a history without an answer, would only
 *   keep an interrupted handoff from finishing: the whole history was read before ADMIN_ROLE was given up.
 * - `nothing`: the handoff finishes, and the verification names the wallet that kept a power.
 */
export type Handover = "all" | "timelock" | "nothing";
const TIMELOCK_POWERS: readonly AuthorityPower[] = ["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "CANCELLER_ROLE"];

/** `coordinator` also loses ADMIN_ROLE in the wizard. */
export async function readHandover(
  client: PublicClient,
  o: { accessManager: Address; timelock: Address; wallet: string; coordinator?: string },
): Promise<Handover> {
  const isAdmin = async (account: string) =>
    ((await client.readContract({ address: o.accessManager, abi: SHIFT_ACCESS_MANAGER_ABI, functionName: "hasRole", args: [0n, account] })) as readonly [boolean, number])[0];
  if ((await isAdmin(o.wallet)) || (o.coordinator && (await isAdmin(o.coordinator)))) return "all";
  return (await client.readContract({ address: o.timelock, abi: SHIFT_TIMELOCK_ABI, functionName: "hasRole", args: [zeroHash, o.wallet] })) ? "timelock" : "nothing";
}

/**
 * The wallets that would keep the powers of the timelock, and the state of the jury draw when the community has one.
 * Through the same client, a second read of the grants asks only for the new blocks.
 */
export async function readPowersOfOthers(
  client: PublicClient,
  o: {
    chainId: number;
    accessManager: Address;
    timelock: Address;
    governor: Address;
    engagements?: Address;
    juryRandomness?: Address;
    /** With `nothing`, the grants are asked only once and other holders are not looked for. */
    handover: Handover;
    wallet: string;
    /** What the wallet loses at the end. Everything when it is not given. */
    walletPowers?: readonly AuthorityPower[];
    apart: ReadonlyArray<{ account?: string; powers?: readonly AuthorityPower[] }>;
    known: readonly string[];
    createdAt?: () => Promise<bigint | undefined>;
  },
): Promise<PowersOfOthers> {
  const { accessManager, timelock, governor, engagements, known, wallet, handover } = o;
  const grants = await readRoleGrants(client, { accessManager, timelock, createdAt: o.createdAt, parts: handover !== "nothing" });
  const jury =
    engagements && (await readJuryRandomnessProblems(client, { chainId: o.chainId, accessManager, engagements, juryRandomness: o.juryRandomness, grants, known }));
  const { problems } =
    handover === "nothing"
      ? { problems: [] }
      : await readOtherAuthorityHolders(client, {
          accessManager, timelock, governor, grants, known, wallet,
          ...(handover === "timelock" ? { powers: TIMELOCK_POWERS } : {}),
          apart: [{ account: wallet, ...(o.walletPowers ? { powers: o.walletPowers } : {}) }, ...o.apart],
        });
  return { grants, ...(jury ? { jury } : {}), others: splitUnread(problems) };
}

export const othersKeepPower = (problems: readonly string[]) => `another wallet would keep the powers of the timelock (${problems.join("; ")})`;
export const notAnswered = (problems: readonly string[]) =>
  `the network node did not answer, so this could not be checked: ${listProblems(problems)}. Try again`;

/** Why a step that cannot be undone has to wait, from a read made right before it. */
export function reasonsToStop({ grants, jury, others }: PowersOfOthers, handover: Handover): string[] {
  const all = handover === "all";
  const roles = splitUnread((all && jury?.roles) || []);
  const unread = [...roles.unread, ...others.unread];
  return [
    ...(others.wrong.length > 0 ? [othersKeepPower(others.wrong)] : []),
    ...(roles.wrong.length > 0 ? [`jury draw: ${roles.wrong.join(", ")}`] : []),
    ...(unread.length > 0 ? [notAnswered(unread)] : []),
    ...(all && grants.gap ? [unreadHistory(grants.gap)] : []),
  ];
}

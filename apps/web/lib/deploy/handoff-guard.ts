import type { Address, PublicClient } from "viem";

import { readOtherAuthorityHolders, type AuthorityPower } from "./authority-holders";
import { readJuryRandomnessProblems, type JuryRandomnessProblems } from "./jury-randomness";
import { readRoleGrants, unreadHistory, type RoleGrants } from "./role-history";
import { listProblems, splitUnread } from "./steady-client";

type Split = ReturnType<typeof splitUnread>;
export type PowersOfOthers = { grants: RoleGrants; jury?: JuryRandomnessProblems; others: Split };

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
    /** False when no power is handed over: the grants are asked only once and other holders are not looked for. */
    handsPowerOver?: boolean;
    powers?: readonly AuthorityPower[];
    apart: ReadonlyArray<{ account?: string; powers?: readonly AuthorityPower[] }>;
    known: readonly string[];
    createdAt?: () => Promise<bigint | undefined>;
  },
): Promise<PowersOfOthers> {
  const { accessManager, timelock, governor, engagements, known, handsPowerOver = true } = o;
  const grants = await readRoleGrants(client, { accessManager, timelock, createdAt: o.createdAt, parts: handsPowerOver });
  const jury =
    engagements && (await readJuryRandomnessProblems(client, { chainId: o.chainId, accessManager, engagements, juryRandomness: o.juryRandomness, grants, known }));
  const { problems } = handsPowerOver
    ? await readOtherAuthorityHolders(client, { accessManager, timelock, governor, grants, known, powers: o.powers, apart: o.apart })
    : { problems: [] };
  return { grants, ...(jury ? { jury } : {}), others: splitUnread(problems) };
}

export const othersKeepPower = (problems: readonly string[]) => `another wallet would keep the powers of the timelock (${problems.join("; ")})`;
export const notAnswered = (problems: readonly string[]) =>
  `the network node did not answer, so this could not be checked: ${listProblems(problems)}. Try again`;

/** Why a step that cannot be undone has to wait, from a read made right before it. */
export function reasonsToStop({ grants, jury, others }: PowersOfOthers): string[] {
  const roles = splitUnread(jury?.roles ?? []);
  const unread = [...roles.unread, ...others.unread];
  return [
    ...(others.wrong.length > 0 ? [othersKeepPower(others.wrong)] : []),
    ...(roles.wrong.length > 0 ? [`jury draw: ${roles.wrong.join(", ")}`] : []),
    ...(unread.length > 0 ? [notAnswered(unread)] : []),
    ...(grants.gap ? [unreadHistory(grants.gap)] : []),
  ];
}

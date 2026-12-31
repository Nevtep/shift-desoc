import { BaseError, ContractFunctionRevertedError, keccak256, stringToHex, type Abi, type Address } from "viem";

import engagementsArtifact from "../../abis/Engagements.json" assert { type: "json" };
import membershipTokenArtifact from "../../abis/MembershipTokenERC20Votes.json" assert { type: "json" };
import paramControllerArtifact from "../../abis/ParamController.json" assert { type: "json" };
import registryArtifact from "../../abis/ValuableActionRegistry.json" assert { type: "json" };
import { parseChainAppeal, parseChainEngagement } from "./chain-state";

export const ENGAGEMENTS_ABI = engagementsArtifact.abi as Abi;
const MEMBERSHIP_TOKEN_ABI = membershipTokenArtifact.abi as Abi;
const PARAM_CONTROLLER_ABI = paramControllerArtifact.abi as Abi;
const REGISTRY_ABI = registryArtifact.abi as Abi;

const MAX_PANELS_PER_EPOCH = keccak256(stringToHex("MAX_PANELS_PER_EPOCH"));
/** `Engagements.DEFAULT_CREDITS_PER_EPOCH`, which is internal: the limit of a community that did not set one. */
const DEFAULT_CREDITS_PER_EPOCH = 10n;

export type VerificationReadClient = {
  readContract(args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
  getBlock(): Promise<{ timestamp: bigint }>;
  simulateContract(args: { address: Address; abi: Abi; functionName: string; args: readonly unknown[]; account: Address }): Promise<unknown>;
};

export type ClaimBlock =
  | "creditsDisabled"
  | "notFinal"
  | "disconnected"
  | "alreadyClaimed"
  | "notJuror"
  | "didNotVote"
  | "votedAgainst"
  | "limitReached"
  | "issuancePaused"
  /** The contract reverts for a reason outside this list. */
  | "refused";

export type VerificationState = {
  /** The outcome can no longer change. */
  final: boolean;
  /** `finalizeVerification` already ran. */
  closed: boolean;
  /** Membership reward of the verification action; null while credits are off. */
  reward: number | null;
  /** Why this wallet cannot claim; null when it can. */
  claimBlock: ClaimBlock | null;
};

type Input = { engagements: Address; communityId: bigint; engagementId: bigint; account?: Address };

function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Unexpected answer from the contract");
  return value;
}

function uint(value: unknown): bigint {
  if (typeof value !== "bigint") throw new Error("Unexpected answer from the contract");
  return value;
}

const includes = (jurors: string[], account: Address) => jurors.some((juror) => juror.toLowerCase() === account.toLowerCase());

/**
 * What `Engagements` would answer to `claimVerificationCredit` and `finalizeVerification`, in the order it checks.
 * Throws when anything cannot be read, so that nothing is offered on a guess.
 */
export async function readVerificationState(client: VerificationReadClient, input: Input): Promise<VerificationState> {
  const { engagements, engagementId } = input;
  const ask = (functionName: string, ...args: unknown[]) => client.readContract({ address: engagements, abi: ENGAGEMENTS_ABI, functionName, args });

  const [final, closed, action] = await Promise.all([
    ask("isFinal", engagementId).then(bool),
    ask("verificationFinalized", engagementId).then(bool),
    ask("verificationAction").then(uint),
  ]);
  if (action === 0n) return { final, closed, reward: null, claimBlock: "creditsDisabled" };

  const registry = (await ask("actionRegistry")) as Address;
  const { membershipTokenReward } = (await client.readContract({
    address: registry,
    abi: REGISTRY_ABI,
    functionName: "getValuableAction",
    args: [action],
  })) as { membershipTokenReward: number };
  const claimBlock = final ? await readClaimBlock(client, input, registry) : "notFinal";
  return { final, closed, reward: Number(membershipTokenReward), claimBlock };
}

/** The checks of a claim that depend on the wallet, once the outcome is final. */
async function readClaimBlock(
  client: VerificationReadClient,
  { engagements, communityId, engagementId, account }: Input,
  registry: Address,
): Promise<ClaimBlock | null> {
  if (!account) return "disconnected";
  const ask = (functionName: string, ...args: unknown[]) => client.readContract({ address: engagements, abi: ENGAGEMENTS_ABI, functionName, args });

  const [claimed, raw, appealId] = await Promise.all([
    ask("verificationClaimed", engagementId, account).then(bool),
    ask("getEngagement", engagementId),
    ask("appealOf", engagementId).then(uint),
  ]);
  if (claimed) return "alreadyClaimed";
  const engagement = parseChainEngagement(raw);
  if (!engagement) throw new Error("Unexpected answer from the contract");

  // A juror of both panels is judged by the first one
  let vote: unknown;
  if (includes(engagement.jurors, account)) {
    vote = await ask("getJurorVote", engagementId, account);
  } else {
    if (appealId === 0n) return "notJuror";
    const appeal = parseChainAppeal(await ask("getAppeal", appealId));
    if (!appeal) throw new Error("Unexpected answer from the contract");
    if (!includes(appeal.jurors, account)) return "notJuror";
    vote = await ask("getAppealJurorVote", appealId, account);
  }
  const [voted, approved] = vote as [unknown, unknown];
  if (!bool(voted)) return "didNotVote";
  if (bool(approved) !== (engagement.status !== "REJECTED")) return "votedAgainst";

  const token = (await ask("membershipToken")) as Address;
  const [params, epoch, { timestamp }] = await Promise.all([
    client.readContract({ address: token, abi: MEMBERSHIP_TOKEN_ABI, functionName: "paramController" }) as Promise<Address>,
    ask("VERIFICATION_EPOCH").then(uint),
    client.getBlock(),
  ]);
  const [limit, used] = await Promise.all([
    client.readContract({ address: params, abi: PARAM_CONTROLLER_ABI, functionName: "getUint256", args: [communityId, MAX_PANELS_PER_EPOCH] }).then(uint),
    ask("verificationCreditsInEpoch", account, timestamp / epoch).then(uint),
  ]);
  if (used >= (limit === 0n ? DEFAULT_CREDITS_PER_EPOCH : limit)) return "limitReached";

  // The credit is an SBT that the registry issues
  if (bool(await client.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "issuancePaused" }))) return "issuancePaused";
  // The rest of that path has no single read: the permissions of Engagements and of the registry, and a contract wallet
  // that does not take SBTs
  try {
    await client.simulateContract({ address: engagements, abi: ENGAGEMENTS_ABI, functionName: "claimVerificationCredit", args: [engagementId], account });
  } catch (error) {
    if (error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionRevertedError)) return "refused";
    throw error;
  }
  return null;
}

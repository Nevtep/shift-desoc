import type { Abi, Address, Hex } from "viem";

import credentialManagerArtifact from "../../abis/CredentialManager.json" assert { type: "json" };
import engagementsArtifact from "../../abis/Engagements.json" assert { type: "json" };
import registryArtifact from "../../abis/ValuableActionRegistry.json" assert { type: "json" };
import sbtPermissionsArtifact from "../../abis/SBTPermissions.json" assert { type: "json" };
import verifierManagerArtifact from "../../abis/VerifierManager.json" assert { type: "json" };
import { SHIFT_ACCESS_MANAGER_ABI } from "../deploy/compiled-abis";
import { resolveFunctionSelector } from "../admin/module-call";
import { mapCanCallToDirectAuthority } from "../admin/write-surface";
import { parseChainEngagement } from "../engagements/chain-state";
import type { EngagementStatus } from "../engagements/engagement-status";
import { WORK_OFFERS_ABI } from "./calls";
import { parseChainOffer, sameAddress, type WorkOffer } from "./offer";
import type { ActionFacts, JuryState, ManagerCall, OfferFacts, OfferViewer } from "./rules";

const CREDENTIALS_ABI = credentialManagerArtifact.abi as Abi;
const ENGAGEMENTS_ABI = engagementsArtifact.abi as Abi;
const REGISTRY_ABI = registryArtifact.abi as Abi;
const PERMISSIONS_ABI = sbtPermissionsArtifact.abi as Abi;
const VERIFIERS_ABI = verifierManagerArtifact.abi as Abi;

export type OfferReadClient = {
  getBlock(): Promise<{ timestamp: bigint }>;
  readContract(args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};

type HeldPosition = { positionTokenId: string; roleTypeId: string | null };

export type ReadOfferInput = {
  moduleAddress: Address;
  offerId: bigint;
  account?: Address;
  modules: { engagementsManager?: Address; credentialManager?: Address; accessManager?: Address };
  /** Open positions of an account. The indexer lists them; the contract confirms the one used. */
  positionsOf: (account: Address) => Promise<readonly HeldPosition[]>;
};

export type OfferState = {
  offer: WorkOffer;
  facts: OfferFacts;
  /** Can the account submit this action and would it get a jury; null when it was not read. */
  action: ActionFacts | null;
  /** What the arbitrator charges now; null when nobody can go to them or it was not read. */
  fee: bigint | null;
  /** The account's permissions on a treasury offer could not be checked. */
  permitsUnknown: boolean;
};

/** Calls of the manager that can matter in each status. */
const MANAGER_CALLS_IN: Partial<Record<WorkOffer["status"], ManagerCall[]>> = {
  OPEN: ["chooseWorker", "cancel"],
  TAKEN: ["cancel"],
  REVIEW: ["accept", "object"],
  REJECTED: ["cancel"],
  DISPUTED: ["submitEvidence"],
};

const reader = (client: OfferReadClient, address: Address, abi: Abi) => (functionName: string, ...args: unknown[]) =>
  client.readContract({ address, abi, functionName, args });

const orNull = <T>(read: Promise<T>): Promise<T | null> => read.catch(() => null);

/**
 * Everything the screens need to decide what is possible, read from the offer's own contract: the indexer can be late.
 * Null when the offer does not exist there. A failed read of the offer throws.
 */
export async function readOfferState(client: OfferReadClient, input: ReadOfferInput): Promise<OfferState | null> {
  const { moduleAddress, offerId, account, modules } = input;
  const read = reader(client, moduleAddress, WORK_OFFERS_ABI);
  const [raw, block, paused, timeout] = await Promise.all([read("getOffer", offerId), client.getBlock(), read("paused"), read("ARBITRATION_TIMEOUT")]);
  const offer = parseChainOffer(moduleAddress, offerId, raw);
  if (!offer) return null;
  const now = Number(block.timestamp);

  const [chosenCannotTake, jury, viewer, fee, action] = await Promise.all([
    offer.status === "OPEN" && offer.chosenWorker ? (read("cannotTakeAgain", offerId, offer.chosenWorker) as Promise<boolean>) : false,
    offer.status === "DELIVERED" ? readJury(client, offer, now) : ({ phase: "unknown" } as JuryState),
    account ? readViewer(client, input, offer, account) : null,
    offer.status === "REVIEW" || offer.status === "REJECTED" ? orNull(read("arbitrationCost", offerId) as Promise<bigint>) : null,
    account && offer.status === "OPEN" ? orNull(readActionFacts(client, offer, account)) : null,
  ]);

  return {
    offer,
    facts: {
      now,
      paused: Boolean(paused),
      arbitrationTimeout: Number(timeout),
      engagementsReplaced: Boolean(modules.engagementsManager) && !sameAddress(offer.engagements, modules.engagementsManager),
      chosenCannotTake: Boolean(chosenCannotTake),
      jury,
      viewer: viewer?.viewer ?? null,
    },
    action,
    fee,
    permitsUnknown: viewer?.permitsUnknown ?? false,
  };
}

async function readViewer(client: OfferReadClient, input: ReadOfferInput, offer: WorkOffer, account: Address) {
  const read = reader(client, input.moduleAddress, WORK_OFFERS_ABI);
  const { credentialManager } = input.modules;
  const [isMember, heldTask, cannotTakeAgain, permits] = await Promise.all([
    credentialManager ? reader(client, credentialManager, CREDENTIALS_ABI)("isMember", account) : false,
    read("taskOf", account),
    read("cannotTakeAgain", input.offerId, account),
    offer.fromTreasury ? orNull(readPermits(client, input, offer, account)) : {},
  ]);
  const viewer: OfferViewer = {
    address: account,
    isMember: Boolean(isMember),
    heldTask: BigInt(heldTask as bigint),
    cannotTakeAgain: Boolean(cannotTakeAgain),
    permits: permits ?? {},
  };
  return { viewer, permitsUnknown: permits === null };
}

/**
 * The same two ways `SBTPermissioned._checkPermitted` accepts: the authority (AccessManager, no position), or an SBT the
 * community gave the permission to.
 */
async function readPermits(client: OfferReadClient, input: ReadOfferInput, offer: WorkOffer, account: Address): Promise<Partial<Record<ManagerCall, bigint>>> {
  const calls = MANAGER_CALLS_IN[offer.status] ?? [];
  if (calls.length === 0 || sameAddress(account, offer.worker)) return {};
  const { accessManager, credentialManager } = input.modules;
  if (!accessManager) throw new Error("The community has no AccessManager");
  const permissions = (await reader(client, input.moduleAddress, WORK_OFFERS_ABI)("permissions")) as Address;
  const ask = reader(client, permissions, PERMISSIONS_ABI);
  let positions: Promise<readonly HeldPosition[]> | null = null;

  const tokenFor = async (call: ManagerCall): Promise<bigint | null> => {
    const selector = resolveFunctionSelector(WORK_OFFERS_ABI, call) as Hex;
    const authority = await reader(client, accessManager, SHIFT_ACCESS_MANAGER_ABI as Abi)("canCall", account, input.moduleAddress, selector);
    if (mapCanCallToDirectAuthority(authority) === "verified") return 0n;
    const { kind, id } = (await ask("getRequirement", input.moduleAddress, selector)) as { kind: number; id: Hex };
    let candidates: bigint[] = [];
    if (Number(kind) === 1) {
      positions ??= input.positionsOf(account);
      candidates = (await positions).filter((p) => p.roleTypeId?.toLowerCase() === id.toLowerCase()).map((p) => BigInt(p.positionTokenId));
    } else if (Number(kind) === 2 && credentialManager) {
      const token = (await reader(client, credentialManager, CREDENTIALS_ABI)("credentialTokenId", id, account)) as bigint;
      candidates = token > 0n ? [token] : [];
    }
    for (const token of candidates) {
      if (await ask("passes", account, input.moduleAddress, selector, token)) return token;
    }
    return null;
  };

  const tokens = await Promise.all(calls.map(tokenFor));
  return Object.fromEntries(calls.flatMap((call, index) => (tokens[index] === null ? [] : [[call, tokens[index]]])));
}

/** Where the decision about the delivered engagement is, with the same steps as `Engagements.isFinal`. */
async function readJury(client: OfferReadClient, offer: WorkOffer, now: number): Promise<JuryState> {
  const read = reader(client, offer.engagements, ENGAGEMENTS_ABI);
  try {
    const [raw, final] = await Promise.all([read("getEngagement", offer.engagementId), read("isFinal", offer.engagementId)]);
    const engagement = parseChainEngagement(raw);
    if (!engagement) return { phase: "unknown" };
    if (final) return { phase: "final", approved: engagement.status === "APPROVED" };
    if (engagement.resolved) {
      const [appeal, resolvedAt, window] = (await Promise.all([
        read("appealOf", offer.engagementId),
        read("resolvedAt", offer.engagementId),
        read("APPEAL_WINDOW"),
      ])) as [bigint, bigint, bigint];
      return BigInt(appeal) > 0n ? { phase: "appealed" } : { phase: "appealOpen", until: Number(resolvedAt) + Number(window) };
    }
    const until = engagement.verifyDeadline.getTime() / 1000;
    const noJury = engagement.jurors.length === 0;
    if (now > until) return { phase: "expired", noJury };
    return { phase: noJury ? "drawing" : "voting", until };
  } catch {
    return { phase: "unknown" };
  }
}

async function readActionFacts(client: OfferReadClient, offer: WorkOffer, account: Address): Promise<ActionFacts> {
  const engagements = reader(client, offer.engagements, ENGAGEMENTS_ABI);
  const id = offer.actionTypeId;
  const [registry, verifierManager, nextAllowed, open] = (await Promise.all([
    engagements("actionRegistry"),
    engagements("verifierManager"),
    engagements("getParticipantCooldown", account, id),
    engagements("activeEngagementCounts", account, id),
  ])) as [Address, Address, bigint, bigint];
  const [active, action, eligible, isVerifier] = (await Promise.all([
    reader(client, registry, REGISTRY_ABI)("isValuableActionActive", id),
    reader(client, registry, REGISTRY_ABI)("getValuableAction", id),
    reader(client, verifierManager, VERIFIERS_ABI)("getEligibleVerifierCount"),
    reader(client, verifierManager, VERIFIERS_ABI)("hasVerifierPower", account),
  ])) as [boolean, { maxConcurrent: bigint | number; panelSize: bigint | number }, bigint, boolean];
  return {
    active,
    nextAllowed: Number(nextAllowed),
    openEngagements: Number(open),
    maxConcurrent: Number(action.maxConcurrent),
    panelSize: Number(action.panelSize),
    eligibleVerifiers: Number(eligible),
    isVerifier,
  };
}

export type DeliverableEngagement = { engagementId: bigint; status: EngagementStatus; resolved: boolean };

/** How many of the newest engagements are read from the chain, for one submitted before the indexer sees it. */
const NEWEST = 50;

/** The worker's engagements that `deliver` would accept, newest first. `indexed`: ids the indexer knows, all checked on chain. */
export async function readDeliverable(
  client: OfferReadClient,
  offer: Pick<WorkOffer, "engagements" | "actionTypeId" | "engagementsBefore">,
  worker: Address,
  indexed: readonly bigint[]
): Promise<DeliverableEngagement[]> {
  const read = reader(client, offer.engagements, ENGAGEMENTS_ABI);
  const before = offer.engagementsBefore ?? 0n;
  const last = BigInt((await read("lastEngagementId")) as bigint);
  const ids = new Set(indexed.filter((id) => id > before && id <= last));
  for (let id = last; id > before && id > last - BigInt(NEWEST); id--) ids.add(id);
  const rows = await Promise.all(
    [...ids].map(async (engagementId) => {
      const engagement = parseChainEngagement(await read("getEngagement", engagementId));
      const fits = engagement && sameAddress(engagement.participant, worker) && BigInt(engagement.valuableActionId) === offer.actionTypeId;
      return fits ? [{ engagementId, status: engagement.status, resolved: engagement.resolved }] : [];
    })
  );
  return rows.flat().sort((a, b) => (a.engagementId > b.engagementId ? -1 : 1));
}

/** `taskOf`: the offer an account has to deliver in this contract, 0 = none. */
export async function readHeldTask(client: OfferReadClient, moduleAddress: Address, account: Address): Promise<bigint> {
  return BigInt((await reader(client, moduleAddress, WORK_OFFERS_ABI)("taskOf", account)) as bigint);
}

import { keccak256, stringToBytes, type Abi, type Address } from "viem";

import communityRegistryArtifact from "../abis/CommunityRegistry.json" assert { type: "json" };

/**
 * Modules the CommunityRegistry keeps outside the fixed `ModuleAddresses` struct. Each one is registered under
 * keccak256 of its name; `useCommunityModules` does not return them. Screens read them with `useExtensionModule`.
 */
export const MEMBERSHIP_INVITES_KEY = keccak256(stringToBytes("membershipInvites"));
export const WORK_OFFERS_KEY = keccak256(stringToBytes("workOffers"));

const COMMUNITY_REGISTRY_ABI = communityRegistryArtifact.abi as Abi;

type ReadClient = {
  readContract(args: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] }): Promise<unknown>;
};

/** Address registered under `key`, or undefined when the community has none. A failed read throws. */
export async function readExtensionModule(
  client: unknown,
  communityRegistry: Address,
  communityId: number | bigint,
  key: `0x${string}`
): Promise<Address | undefined> {
  const value = await (client as ReadClient).readContract({
    address: communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "extensionModules",
    args: [BigInt(communityId), key]
  });
  if (typeof value !== "string" || !/^0x[a-fA-F0-9]{40}$/.test(value)) {
    throw new Error("CommunityRegistry.extensionModules returned no address");
  }
  return /^0x0{40}$/.test(value) ? undefined : (value as Address);
}

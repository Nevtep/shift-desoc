export type CommunityMetadataInput = { name: string; description: string; image: string };

/** Metadata document pinned to IPFS; empty fields are omitted. */
export function buildCommunityMetadata(input: CommunityMetadataInput): Record<string, string> {
  const out: Record<string, string> = {};
  const name = input.name.trim();
  const description = input.description.trim();
  const image = input.image.trim();
  if (name) out.name = name;
  if (description) out.description = description;
  if (image) out.image = image;
  return out;
}

export const cidToUri = (cid: string): string => (cid.startsWith("ipfs://") ? cid : `ipfs://${cid}`);

export function validateParentId(raw: string, communityId: number): { ok: true; value: bigint } | { ok: false; reason: string } {
  const value = raw.trim();
  if (!/^\d+$/.test(value)) return { ok: false, reason: "invalid" };
  if (Number(value) === communityId) return { ok: false, reason: "self" };
  return { ok: true, value: BigInt(value) };
}

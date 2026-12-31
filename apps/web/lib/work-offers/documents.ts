import type { Document } from "../ipfs/schemas";

type Doc<T extends Document["type"]> = Extract<Document, { type: T }>;

export const offerDocument = (input: { title: string; body: string }): Doc<"workOffer"> => ({
  type: "workOffer",
  version: "1",
  title: input.title.trim(),
  bodyMarkdown: input.body.trim(),
});

export const evidenceDocument = (text: string): Doc<"workOfferEvidence"> => ({ type: "workOfferEvidence", version: "1", bodyMarkdown: text.trim() });

/** One link and nothing else: it goes on chain as written instead of inside an uploaded document. */
export const isLinkUri = (text: string): boolean => /^(https?|ipfs):\/\/\S+$/i.test(text.trim());

/** Uploads a document through the app's API and returns its `ipfs://` address. */
export async function uploadDocument(document: Document): Promise<string> {
  const response = await fetch("/api/ipfs/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ payload: document }),
  });
  const result = (await response.json().catch(() => null)) as { cid?: string; error?: string } | null;
  if (!response.ok || !result?.cid) throw new Error(result?.error ?? `HTTP ${response.status}`);
  return `ipfs://${result.cid}`;
}

/** Evidence as the contract takes it: the link itself, or the address of the uploaded text. */
export async function evidenceUri(input: string): Promise<string> {
  return isLinkUri(input) ? input.trim() : uploadDocument(evidenceDocument(input));
}

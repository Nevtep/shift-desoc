import { describe, expect, it } from "vitest";

import { DocumentSchema } from "../../../lib/ipfs/schemas";
import { evidenceDocument, isLinkUri, offerDocument } from "../../../lib/work-offers/documents";

describe("documents of a work offer", () => {
  it("the description and the evidence are documents the app can open again", () => {
    const offer = offerDocument({ title: "Paint the hall", body: "Two coats" });
    expect(DocumentSchema.parse(offer)).toMatchObject({ type: "workOffer", title: "Paint the hall", bodyMarkdown: "Two coats" });
    const evidence = evidenceDocument("The paint is not dry");
    expect(DocumentSchema.parse(evidence)).toMatchObject({ type: "workOfferEvidence", bodyMarkdown: "The paint is not dry" });
  });
  it("a single link is sent as it is; text is uploaded", () => {
    expect(isLinkUri("https://example.org/a")).toBe(true);
    expect(isLinkUri("ipfs://cid")).toBe(true);
    expect(isLinkUri("see https://example.org/a")).toBe(false);
    expect(isLinkUri("https://example.org/a and more")).toBe(false);
    expect(isLinkUri("javascript:alert(1)")).toBe(false);
  });
});

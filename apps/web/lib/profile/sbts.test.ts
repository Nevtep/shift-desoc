import { describe, expect, it } from "vitest";

import { describeSbtStatus, groupSbtsByKind, SBT_KIND_ORDER, type WalletSbtDto } from "./sbts";

const sbt = (over: Partial<WalletSbtDto>): WalletSbtDto => ({
  kind: "CREDENTIAL", tokenId: "9", status: "active", label: "solidity-101", outcome: null, detail: null, linkedTokenId: null,
  issuedAt: "2026-01-02T00:00:00.000Z", endedAt: null, txHash: "0x1", ...over,
});

describe("describeSbtStatus", () => {
  it("marks active, revoked and closed tokens clearly", () => {
    expect(describeSbtStatus(sbt({}))).toBe("Active");
    expect(describeSbtStatus(sbt({ status: "revoked", endedAt: "2026-01-06T00:00:00.000Z", detail: "fraud" }))).toBe("Revoked 2026-01-06 — fraud");
    expect(describeSbtStatus(sbt({ kind: "POSITION", status: "closed", outcome: "SUCCESS", endedAt: "2026-01-07T00:00:00.000Z" }))).toBe("Closed 2026-01-07 — SUCCESS");
  });
  it("omits missing dates and details", () => {
    expect(describeSbtStatus(sbt({ status: "revoked", endedAt: null }))).toBe("Revoked");
  });
});

describe("groupSbtsByKind", () => {
  it("groups in the canonical kind order and drops empty groups", () => {
    const groups = groupSbtsByKind([sbt({ kind: "POSITION", tokenId: "2" }), sbt({ kind: "WORK", tokenId: "1" }), sbt({ kind: "POSITION", tokenId: "3" })]);
    expect(groups.map((g) => g.kind)).toEqual(["WORK", "POSITION"]);
    expect(groups[1]!.items.map((i) => i.tokenId)).toEqual(["2", "3"]);
    expect(SBT_KIND_ORDER).toEqual(["WORK", "ROLE", "CREDENTIAL", "POSITION", "INVESTMENT"]);
  });
});

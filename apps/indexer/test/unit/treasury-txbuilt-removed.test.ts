import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.join(__dirname, "../..", p), "utf8");

describe("SHI-294: TxBuilt is not indexed", () => {
  it("has no TreasuryAdapter:TxBuilt handler", () => {
    expect(read("src/economy/treasury-handlers.ts")).not.toContain("TxBuilt");
  });

  it("has no treasury_tx_builds table", () => {
    const schema = read("ponder.schema.ts");
    expect(schema).not.toContain("treasuryTxBuilds");
    expect(schema).not.toContain("treasury_tx_builds");
  });

  it("keeps the PolicyUpdated handler and the treasury endpoint", () => {
    const handlers = read("src/economy/treasury-handlers.ts");
    expect(handlers).toContain('ponder.on("TreasuryAdapter:PolicyUpdated"');
    expect(handlers).toContain('ponder.get("/communities/:communityId/treasury"');
  });
});

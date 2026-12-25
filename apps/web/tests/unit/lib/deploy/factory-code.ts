import fs from "node:fs";
import path from "node:path";

const FACTORIES = ["GovernanceLayerFactory", "VerificationLayerFactory", "EconomicLayerFactory", "CommerceLayerFactory", "CoordinationLayerFactory"];

/** Code on chain of each layer factory the tests configure (`tests/unit/setup.ts`), as today's bundle deploys it. */
export const currentFactoryCode: Record<string, `0x${string}`> = Object.fromEntries(
  FACTORIES.map((name, i) => {
    const { bytecode } = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../../lib/deploy/bundled-contracts/${name}.json`), "utf8")) as { bytecode: string };
    // The creation code ends its own part with RETURN, INVALID; the rest is what stays on chain.
    return [`0x${(0x121 + i).toString(16).padStart(40, "0")}`, `0x${bytecode.slice(bytecode.indexOf("f3fe") + 4)}`];
  })
);

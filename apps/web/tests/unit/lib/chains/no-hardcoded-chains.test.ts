import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import list from "../../../../../../config/networks.json";
import safe from "../../../../../../config/safe-deployments.json";

const ROOT = path.resolve(__dirname, "../../../../../..");
const CODE = /\.(ts|tsx|mjs|cjs|js|json|sh)$/;
/** Tests name networks on purpose, ABIs and bytecode are compiler output, and the legacy scripts are kept for reference. */
const SKIP = /(^|\/)(tests?|abis|generated)\/|\.test\.|\.d\.ts$|^scripts\/legacy\/|^apps\/web\/lib\/deploy\/compiled-/;
const FOLDERS = ["apps/web", "apps/indexer", "packages", "scripts", "hardhat.config.ts", "package.json"];

const networks = Object.values(list.networks);
const safeAddresses = Object.values(safe.chains).flatMap((chain) =>
  Object.values(chain).flatMap((entry) => (entry && typeof entry === "object" ? [entry.address] : []))
);
const hosts = networks.flatMap((network) => [new URL(network.explorer).host, new URL(network.publicRpc).host]);
const addresses = [...networks.flatMap((network) => [network.usdc, network.juryVrf?.wrapper]), ...safeAddresses].filter(
  (value): value is string => Boolean(value)
);
// Ethereum's id is 1, which no search can tell from a number
const ids = networks.map((network) => String(network.id)).filter((id) => id !== "1");
const escaped = (value: string) => value.replace(/[.]/g, "\\.");
const FORBIDDEN = new RegExp(`(?<![\\w.])(${ids.join("|")})(?![\\w.])|${[...new Set([...hosts, ...addresses])].map(escaped).join("|")}`, "i");

describe("network list guard (SHI-349)", () => {
  it("finds an id, an address, an explorer and a public node", () => {
    for (const value of ["chainId: 421614", "x = 84532;", '"42161"', "https://arbiscan.io/tx", "https://sepolia.base.org", "0x75FAF114eafb1BDbe2F0316DF893fd58CE46AA4d"]) {
      expect(value).toMatch(FORBIDDEN);
    }
    for (const value of ["1284532", "0x84532a", "id: 1"]) expect(value).not.toMatch(FORBIDDEN);
  });

  it("keeps ids, addresses, explorers and nodes of the networks inside config/", () => {
    // Tracked files, and new ones that are not ignored
    const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...FOLDERS], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter((file) => CODE.test(file) && !SKIP.test(file) && !file.includes("node_modules"));
    expect(files.length).toBeGreaterThan(300);
    const offenders: string[] = [];
    for (const file of new Set(files)) {
      let text: string;
      try {
        text = readFileSync(path.join(ROOT, file), "utf8");
      } catch {
        continue; // deleted and not committed yet
      }
      text.split("\n").forEach((line, index) => {
        if (FORBIDDEN.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim().slice(0, 160)}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});

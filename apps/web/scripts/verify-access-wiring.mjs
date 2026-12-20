#!/usr/bin/env node

import { readFileSync } from "node:fs";

import { createPublicClient, http, keccak256, toBytes } from "viem";

import { loadAccessChecks } from "./access-matrix-checks.mjs";

const ACCESS_MANAGER_ABI = [
  {
    type: "function",
    name: "ADMIN_ROLE",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint64" }]
  },
  {
    type: "function",
    name: "getTargetFunctionRole",
    stateMutability: "view",
    inputs: [
      { name: "target", type: "address" },
      { name: "selector", type: "bytes4" }
    ],
    outputs: [{ name: "roleId", type: "uint64" }]
  },
  {
    type: "function",
    name: "hasRole",
    stateMutability: "view",
    inputs: [
      { name: "roleId", type: "uint64" },
      { name: "account", type: "address" }
    ],
    outputs: [
      { name: "isMember", type: "bool" },
      { name: "executionDelay", type: "uint32" }
    ]
  }
];

// Canonical matrix: apps/web/lib/deploy/access-matrix.json (SHI-233). Edit it there, never here.
const CHECKS = loadAccessChecks();

const { networks: NETWORKS, default: DEFAULT_NETWORK } = JSON.parse(
  readFileSync(new URL("../../../config/networks.json", import.meta.url), "utf8")
);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1];
    out[key.slice(2)] = value;
    i += 1;
  }
  return out;
}

function requireAddress(args, key) {
  const value = args[key];
  if (!value || !/^0x[a-fA-F0-9]{40}$/.test(value)) {
    throw new Error(`Missing or invalid --${key} address`);
  }
  return value;
}

function selector(signature) {
  return `0x${keccak256(toBytes(signature)).slice(2, 10)}`;
}

// Every contract the matrix names, so a new module cannot be left out of the check.
const ADDRESS_KEYS = [...new Set(["accessManager", "timelock", ...CHECKS.map((check) => check.targetKey)])];

function usage() {
  return [
    "Usage:",
    "node apps/web/scripts/verify-access-wiring.mjs --rpcUrl <url> --chain <network> \\",
    `  ${ADDRESS_KEYS.map((key) => `--${key} <0x...>`).join(" ")}`,
    `Networks: ${Object.keys(NETWORKS).join(", ")}`
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.rpcUrl) {
    console.error(usage());
    process.exit(1);
  }

  const chain = args.chain ?? DEFAULT_NETWORK;
  if (!NETWORKS[chain]) throw new Error(`Unknown network "${chain}". Use one of ${Object.keys(NETWORKS).join(", ")}.`);
  const addresses = Object.fromEntries(ADDRESS_KEYS.map((key) => [key, requireAddress(args, key)]));

  const client = createPublicClient({ transport: http(args.rpcUrl) });
  const chainId = await client.getChainId();
  if (chainId !== NETWORKS[chain].id) throw new Error(`--rpcUrl answers for network ${chainId}, not ${chain} (${NETWORKS[chain].id}).`);
  const adminRole = await client.readContract({
    address: addresses.accessManager,
    abi: ACCESS_MANAGER_ABI,
    functionName: "ADMIN_ROLE"
  });

  const rows = [];
  let ok = true;

  for (const check of CHECKS) {
    const target = addresses[check.targetKey];
    const sigSelector = selector(check.signature);

    const role = await client.readContract({
      address: addresses.accessManager,
      abi: ACCESS_MANAGER_ABI,
      functionName: "getTargetFunctionRole",
      args: [target, sigSelector]
    });

    const expected = check.role === "ADMIN" ? BigInt(adminRole) : BigInt(check.role);

    const [timelockHasRole] = await client.readContract({
      address: addresses.accessManager,
      abi: ACCESS_MANAGER_ABI,
      functionName: "hasRole",
      args: [expected, addresses.timelock]
    });

    const actual = BigInt(role);
    const rowOk = actual === expected && (check.role !== "ADMIN" || timelockHasRole === true);
    if (!rowOk) ok = false;

    rows.push({
      target,
      signature: check.signature,
      selector: sigSelector,
      role: actual.toString(),
      expectedRole: expected.toString(),
      timelockHasRole,
      ok: rowOk
    });
  }

  const [timelockHasAdminRole] = await client.readContract({
    address: addresses.accessManager,
    abi: ACCESS_MANAGER_ABI,
    functionName: "hasRole",
    args: [BigInt(adminRole), addresses.timelock]
  });

  const report = {
    chain: chain.name,
    accessManager: addresses.accessManager,
    timelock: addresses.timelock,
    timelockHasAdminRole,
    ok: ok && timelockHasAdminRole === true,
    checks: rows
  };

  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

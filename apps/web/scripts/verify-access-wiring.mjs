#!/usr/bin/env node

import { createPublicClient, http, keccak256, toBytes } from "viem";
import { base, baseSepolia } from "viem/chains";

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

function usage() {
  return [
    "Usage:",
    "node apps/web/scripts/verify-access-wiring.mjs \\",
    "  --rpcUrl <url> --chain base_sepolia|base \\",
    "  --accessManager <0x...> --timelock <0x...> \\",
    "  --valuableActionRegistry <0x...> --verifierElection <0x...> --verifierManager <0x...> \\",
    "  --verifierPowerToken <0x...> --engagements <0x...> --positionManager <0x...> --credentialManager <0x...> \\",
    "  --membershipToken <0x...> --valuableActionSBT <0x...> --cohortRegistry <0x...> --investmentCohortManager <0x...> \\",
    "  --commerceDisputes <0x...> --housingManager <0x...> \\",
    "  --revenueRouter <0x...> --treasuryAdapter <0x...> \\",
    "  --marketplace <0x...>"
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.rpcUrl) {
    console.error(usage());
    process.exit(1);
  }

  const addresses = {
    accessManager: requireAddress(args, "accessManager"),
    timelock: requireAddress(args, "timelock"),
    valuableActionRegistry: requireAddress(args, "valuableActionRegistry"),
    verifierElection: requireAddress(args, "verifierElection"),
    verifierManager: requireAddress(args, "verifierManager"),
    verifierPowerToken: requireAddress(args, "verifierPowerToken"),
    engagements: requireAddress(args, "engagements"),
    positionManager: requireAddress(args, "positionManager"),
    credentialManager: requireAddress(args, "credentialManager"),
    membershipToken: requireAddress(args, "membershipToken"),
    valuableActionSBT: requireAddress(args, "valuableActionSBT"),
    cohortRegistry: requireAddress(args, "cohortRegistry"),
    investmentCohortManager: requireAddress(args, "investmentCohortManager"),
    revenueRouter: requireAddress(args, "revenueRouter"),
    treasuryAdapter: requireAddress(args, "treasuryAdapter"),
    commerceDisputes: requireAddress(args, "commerceDisputes"),
    housingManager: requireAddress(args, "housingManager"),
    marketplace: requireAddress(args, "marketplace")
  };

  const chain = args.chain === "base" ? base : baseSepolia;
  const client = createPublicClient({ chain, transport: http(args.rpcUrl) });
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

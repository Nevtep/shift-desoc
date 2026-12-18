// Behavior tests for scripts/check-coverage.sh, run with a stubbed `forge` on PATH.
// Run: pnpm cov:gate:test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(ROOT, "scripts/check-coverage.sh");

const row = (file, lines) => `| ${file} | ${lines} | 90.00% (9/10) | 80.00% (8/10) | 100.00% (5/5) |`;
const report = (...rows) =>
  ["| File | % Lines | % Statements | % Branches | % Funcs |", "|---|---|---|---|---|", ...rows].join("\n");

/** Runs `script` with a `forge` stub that prints `output` (also into `file`, if given) and exits with `code`. */
function runGate(output, code = 0, script = GATE, file = "/dev/null") {
  const dir = mkdtempSync(join(tmpdir(), "cov-gate-"));
  try {
    writeFileSync(join(dir, "output.txt"), output);
    writeFileSync(
      join(dir, "forge"),
      `#!/bin/bash\necho "$* cwd=$PWD" >> "${dir}/calls.txt"\ncat "${dir}/output.txt" | tee "${file}"\nexit ${code}\n`,
    );
    chmodSync(join(dir, "forge"), 0o755);
    const result = spawnSync("bash", [script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
    });
    const log = join(dir, "calls.txt");
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    return { status: result.status, output: result.stdout + result.stderr, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("fails with the forge error and no coverage figure when forge coverage fails", () => {
  const { status, output } = runGate("Error: Compiler run failed:\nError: Yul exception: too deep in the stack", 1);
  assert.notEqual(status, 0);
  assert.match(output, /too deep in the stack/);
  assert.match(output, /could not be computed/);
  assert.doesNotMatch(output, /\d+\.\d+%|estimated|PASSED/i);
});

test("fails when forge succeeds without printing a coverage table", () => {
  const { status, output } = runGate("No files changed, compilation skipped");
  assert.notEqual(status, 0);
  assert.match(output, /could not be computed/);
  assert.doesNotMatch(output, /PASSED/);
});

test("passes and prints the measured figure of every contract", () => {
  const { status, output } = runGate(
    report(
      row("contracts/core/ShiftGovernor.sol", "86.00% (86/100)"),
      row("contracts/modules/Engagements.sol", "71.50% (143/200)"),
      row("Total", "76.33% (229/300)"),
    ),
  );
  assert.equal(status, 0, output);
  assert.match(output, /ShiftGovernor\.sol.*86\.00% \(86\/100\)/);
  assert.match(output, /Engagements\.sol.*71\.50% \(143\/200\)/);
  assert.match(output, /Total.*76\.33% \(229\/300\)/);
  assert.match(output, /PASSED/);
});

test("fails when a gated contract is below the threshold", () => {
  const { status, output } = runGate(
    report(row("contracts/core/ShiftGovernor.sol", "85.99% (8599/10000)"), row("Total", "85.99% (8599/10000)")),
  );
  assert.notEqual(status, 0);
  assert.match(output, /ShiftGovernor: 85\.99%/);
  assert.doesNotMatch(output, /PASSED/);
});

test("fails when a gated contract is missing from the report", () => {
  const { status, output } = runGate(
    report(row("contracts/modules/Engagements.sol", "99.00% (99/100)"), row("Total", "99.00% (99/100)")),
  );
  assert.notEqual(status, 0);
  assert.match(output, /ShiftGovernor: not found/);
});

test("measures once, on a patched copy of the project, without the optimizer", () => {
  const { calls } = runGate(report(row("contracts/core/ShiftGovernor.sol", "90.00% (9/10)")));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^coverage --ir-minimum .*--report summary/);
  assert.doesNotMatch(calls[0], new RegExp(`cwd=${ROOT}$`));
});

test("fails without running forge when the coverage patch no longer matches the contracts", () => {
  const root = mkdtempSync(join(tmpdir(), "cov-root-"));
  try {
    for (const path of ["contracts", "test", "config", "foundry.toml", "remappings.txt", "scripts"]) {
      cpSync(join(ROOT, path), join(root, path), { recursive: true });
    }
    const governor = join(root, "contracts/core/ShiftGovernor.sol");
    writeFileSync(governor, readFileSync(governor, "utf8").replaceAll("calldata targets", "calldata targetLists"));
    const { status, output, calls } = runGate(
      report(row("contracts/core/ShiftGovernor.sol", "99.00% (99/100)")),
      0,
      join(root, "scripts/check-coverage.sh"),
    );
    assert.notEqual(status, 0);
    assert.match(output, /no longer matches the contracts/);
    assert.deepEqual(calls, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("forge:cov leaves lcov.info in the repository root and returns the forge exit code", () => {
  const root = mkdtempSync(join(tmpdir(), "cov-root-"));
  try {
    for (const path of ["contracts", "test", "config", "foundry.toml", "remappings.txt", "scripts"]) {
      cpSync(join(ROOT, path), join(root, path), { recursive: true });
    }
    const wrapper = join(root, "scripts/forge-coverage.sh");
    assert.equal(runGate("TN:", 0, wrapper, "lcov.info").status, 0);
    assert.equal(readFileSync(join(root, "lcov.info"), "utf8"), "TN:");
    assert.equal(runGate("Error: failing tests", 3, wrapper).status, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Behavior tests for scripts/check-coverage.sh, run with a stubbed `forge` on PATH.
// Run: pnpm cov:gate:test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(ROOT, "scripts/check-coverage.sh");

const row = (file, lines, branches = "90.00% (9/10)") =>
  `| ${file} | ${lines} | 90.00% (9/10) | ${branches} | 100.00% (5/5) |`;
const report = (...rows) =>
  ["| File | % Lines | % Statements | % Branches | % Funcs |", "|---|---|---|---|---|", ...rows].join("\n");

/** Contracts that define functions: each one must be measured. */
const CONTRACTS = readdirSync(join(ROOT, "contracts"), { recursive: true })
  .map((path) => `contracts/${path}`)
  .filter((path) => path.endsWith(".sol"))
  .filter((path) => {
    const source = readFileSync(join(ROOT, path), "utf8");
    return /^(abstract )?contract /m.test(source) && /^ {4}function /m.test(source);
  });

/** A report where every contract passes, except for the rows replaced (or removed with `null`) in `changes`. */
const fullReport = (changes = {}) =>
  report(
    ...CONTRACTS.map((path) => (path in changes ? changes[path] : row(path, "95.00% (95/100)"))).filter(Boolean),
    row("Total", "95.00% (950/1000)"),
  );
const ROUTER = "contracts/modules/RevenueRouter.sol";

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

test("passes and prints the measured figures when every contract meets both minimums", () => {
  const { status, output } = runGate(fullReport({ [ROUTER]: row(ROUTER, "86.00% (86/100)", "95.00% (95/100)") }));
  assert.equal(status, 0, output);
  assert.match(output, /RevenueRouter\.sol.*86\.00% \(86\/100\).*95\.00% \(95\/100\)/);
  assert.match(output, /Total.*95\.00% \(950\/1000\)/);
  assert.match(output, /PASSED/);
});

test("fails when any contract is below the line minimum", () => {
  const { status, output } = runGate(fullReport({ [ROUTER]: row(ROUTER, "85.99% (8599/10000)") }));
  assert.notEqual(status, 0);
  assert.match(output, /RevenueRouter\.sol: 85\.99% of lines/);
  assert.doesNotMatch(output, /PASSED/);
});

test("fails when any contract is below the branch minimum", () => {
  const { status, output } = runGate(fullReport({ [ROUTER]: row(ROUTER, "95.00% (95/100)", "94.00% (94/100)") }));
  assert.notEqual(status, 0);
  assert.match(output, /RevenueRouter\.sol: 94\.00% of branches/);
  assert.doesNotMatch(output, /PASSED/);
});

test("lets a small contract leave two branches uncovered, but not three", () => {
  // Some guards cannot be reached, and in a small contract one of them is a large percentage
  assert.equal(runGate(fullReport({ [ROUTER]: row(ROUTER, "95.00% (95/100)", "77.78% (7/9)") })).status, 0);
  const { status, output } = runGate(fullReport({ [ROUTER]: row(ROUTER, "95.00% (95/100)", "66.67% (6/9)") }));
  assert.notEqual(status, 0);
  assert.match(output, /RevenueRouter\.sol: 66\.67% of branches/);
});

test("names every contract that is below a minimum", () => {
  const governor = "contracts/core/ShiftGovernor.sol";
  const { status, output } = runGate(
    fullReport({ [ROUTER]: row(ROUTER, "50.00% (5/10)"), [governor]: row(governor, "95.00% (95/100)", "10.00% (1/10)") }),
  );
  assert.notEqual(status, 0);
  assert.match(output, /RevenueRouter\.sol: 50\.00% of lines/);
  assert.match(output, /ShiftGovernor\.sol: 10\.00% of branches/);
});

test("accepts a contract without branches, but not one without measured lines", () => {
  assert.equal(runGate(fullReport({ [ROUTER]: row(ROUTER, "95.00% (95/100)", "100.00% (0/0)") })).status, 0);
  const { status, output } = runGate(fullReport({ [ROUTER]: row(ROUTER, "100.00% (0/0)") }));
  assert.notEqual(status, 0);
  assert.match(output, /RevenueRouter\.sol: no lines were measured/);
});

test("fails when a contract is missing from the report", () => {
  const { status, output } = runGate(fullReport({ [ROUTER]: null }));
  assert.notEqual(status, 0);
  assert.match(output, /RevenueRouter\.sol: not in the coverage report/);
});

test("measures once, on a patched copy of the project, without the optimizer", () => {
  const { calls } = runGate(fullReport());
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
    const { status, output, calls } = runGate(fullReport(), 0, join(root, "scripts/check-coverage.sh"));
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

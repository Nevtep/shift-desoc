#!/bin/bash

# Runs `forge coverage` on a temporary copy of the project, with scripts/coverage-stack-depth.patch
# applied so the contracts compile without the optimizer. The repository sources are not touched.
# Arguments are passed to `forge coverage`; an lcov report is written to lcov.info in the repo root.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT

cp -R "$ROOT/contracts" "$ROOT/test" "$ROOT/config" "$ROOT/foundry.toml" "$ROOT/remappings.txt" "$BUILD/"
ln -s "$ROOT/lib" "$BUILD/lib"
ln -s "$ROOT/node_modules" "$BUILD/node_modules"

cd "$BUILD"
# -F0: no fuzz, so a contract change that touches the patched lines fails here instead of being misapplied.
if ! patch -p1 -F0 --batch --forward < "$ROOT/scripts/coverage-stack-depth.patch"; then
    echo "Error: scripts/coverage-stack-depth.patch no longer matches the contracts; update the patch." >&2
    exit 1
fi

# Two tests check the production build, not the contract behavior, so they cannot run here:
# one reads the compiled artifact in out/, the other asserts a gas budget for optimized code.
forge coverage --ir-minimum \
    --no-match-coverage '^(test|lib|node_modules)/' \
    --no-match-test '^(testCompiledAbiHasNoTxBuiltEvent|testEachTransactionStaysUnderBudget)\(' \
    "$@"

if [ -f lcov.info ]; then
    mv lcov.info "$ROOT/lcov.info"
fi

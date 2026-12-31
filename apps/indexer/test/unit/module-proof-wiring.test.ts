import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

import { WIRED_FUNCTIONS } from "../../src/discovery/module-proof";

// The AccessManager proof (SHI-359) reads functions that the deploy restricts to a role. They must stay restricted.
const matrix = JSON.parse(readFileSync(join(__dirname, "../../../web/lib/deploy/access-matrix.json"), "utf8"));
const OPTIONAL = new Set(["CREDENTIAL_MANAGER_APPROVER_ROLE", "JURY_RANDOMNESS_CALLER_ROLE", "ENGAGEMENTS_JURY_ASSIGNER_ROLE"]);

test.each(Object.entries(WIRED_FUNCTIONS))("the deploy restricts %s.%s to a role that is not ADMIN", (field, signature) => {
  const entry = matrix.entries.find((one: any) => one.target === field && one.signatures.includes(signature));
  expect(entry, `${field}.${signature} is not in the access matrix`).toBeDefined();
  expect(entry.role).not.toBe(matrix.adminRole);
  expect(OPTIONAL.has(entry.role)).toBe(false);
});

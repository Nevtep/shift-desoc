import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// `@/generated` is a virtual module that only exists inside the Ponder runtime. Tests that execute handler bodies get a
// registry stub instead (test/support/ponder-stub.ts), so handlers can be driven with fake events and a fake database.
//
// Ponder does not export the store its handlers write to. Tests that need the real one (test/support/real-store.ts) load
// it from the source in the package, whose own imports start with `@/`.
const ponderSource = `${realpathSync(fileURLToPath(new URL("./node_modules/@ponder/core", import.meta.url)))}/src`;

export default defineConfig({
  resolve: {
    alias: [
      { find: "@/generated", replacement: fileURLToPath(new URL("./test/support/ponder-stub.ts", import.meta.url)) },
      { find: "ponder-source", replacement: ponderSource },
      { find: /^(@ponder\/common|.*\/common\/src\/queue\.js)$/, replacement: fileURLToPath(new URL("./test/support/ponder-queue.ts", import.meta.url)) },
      { find: /^@\/(common|drizzle|indexing-store|utils)\//, replacement: `${ponderSource}/$1/` },
    ],
  },
  // The first part of the name of every table, which Ponder sets in each deploy
  test: { env: { PONDER_EXPERIMENTAL_INSTANCE_ID: "test" }, server: { deps: { inline: [/@ponder\/core\/src\//] } } },
});

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// `@/generated` is a virtual module that only exists inside the Ponder runtime. Tests that execute handler bodies get a
// registry stub instead (test/support/ponder-stub.ts), so handlers can be driven with fake events and a fake database.
export default defineConfig({
  resolve: {
    alias: {
      "@/generated": fileURLToPath(new URL("./test/support/ponder-stub.ts", import.meta.url)),
    },
  },
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { describe, expect, it } from "vitest";

// SHI-239: assert on the CSS the build really emits, not on the source text of globals.css.
async function compile(): Promise<string> {
  const from = join(process.cwd(), "app/globals.css");
  const config = (await import("../../../tailwind.config")).default;
  const result = await postcss([tailwindcss({ ...config, content: [{ raw: "", extension: "html" }] })]).process(readFileSync(from, "utf8"), { from });
  return result.css;
}

describe("compiled form control theme", () => {
  it("paints select, textarea, text inputs and option with the cream theme background and never black", async () => {
    const css = await compile();
    const rule = (needle: RegExp) => css.split("}").filter((block) => needle.test(block.split("{")[0])).join("}");
    for (const selector of [/(^|,)\s*select\s*(,|$)/, /(^|,)\s*textarea\s*(,|$)/, /input:not\(\[type="?checkbox"?\]\)/, /(^|,)\s*option\s*(,|$)/]) {
      const block = rule(selector);
      expect(block, String(selector)).toMatch(/background-color:\s*rgb\(246 240 225/);
      expect(block, String(selector)).not.toMatch(/#000|black/);
    }
    expect(css).toMatch(/color-scheme:\s*light/);
  });
});

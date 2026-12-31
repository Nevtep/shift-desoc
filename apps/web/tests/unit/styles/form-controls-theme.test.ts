import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

describe("global form control theme", () => {
  it("pins a single light color scheme so native controls are not painted dark on dark OS themes", () => {
    expect(css).toMatch(/:root\s*{[^}]*color-scheme:\s*light;/);
    expect(css).not.toMatch(/color-scheme:\s*light dark/);
  });

  it("gives every input, select and textarea the theme background and text color", () => {
    expect(css).toMatch(/@layer base\s*{[^}]*input:not\([^)]*\)[^{]*select,\s*textarea,\s*option\s*{\s*@apply bg-background text-foreground;/s);
  });
});

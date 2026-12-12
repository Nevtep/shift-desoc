import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "../../../components/communities/overview", p), "utf8");

describe("community overview does not overflow on phones", () => {
  it("modules rows wrap and let the label shrink instead of forcing the card wider", () => {
    const src = read("module-summary.tsx");
    expect(src).toMatch(/flex-wrap/);
    expect(src).toMatch(/min-w-0/);
    expect(src).toMatch(/break-words/);
  });

  it("parameter rows wrap long values", () => {
    const src = read("parameter-summary.tsx");
    expect(src).toMatch(/flex-wrap/);
    expect(src).toMatch(/break-words/);
    expect(src).toMatch(/min-w-0/);
  });

  it("full addresses and long labels break inside the access card", () => {
    const src = read("access-summary.tsx");
    expect(src).toMatch(/break-all/);
    expect(src).toMatch(/break-words/);
  });

  it("the two-column grid has an explicit shrinkable single column on phones", () => {
    const src = read("overview-page.tsx");
    expect(src).toMatch(/grid-cols-1/);
    expect(src).toMatch(/min-w-0/);
  });

  it("every card in the technical detail can shrink", () => {
    const src = read("technical-detail.tsx");
    expect(src).toMatch(/min-w-0/);
  });
});

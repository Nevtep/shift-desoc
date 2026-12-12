import { describe, expect, it } from "vitest";

import { buildProjectId, summarizeProjects } from "../../src/commerce/projects";

describe("project shells helpers", () => {
  it("builds a community-scoped id", () => {
    expect(buildProjectId(7, 3n)).toBe("7:3");
  });

  it("summarizes projects by creator", () => {
    const s = summarizeProjects([{ creator: "0xa" }, { creator: "0xb" }, { creator: "0xa" }]);
    expect(s).toEqual({ total: 3, creators: 2 });
  });
});

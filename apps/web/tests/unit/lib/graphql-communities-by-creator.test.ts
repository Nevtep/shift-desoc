import { describe, expect, it } from "vitest";

import { CommunitiesByCreatorQuery } from "../../../lib/graphql/queries";

const text = CommunitiesByCreatorQuery.replace(/\s+/g, " ");

describe("CommunitiesByCreatorQuery", () => {
  it("is a named query filtering communities by creator and chain", () => {
    expect(text).toContain("query CommunitiesByCreator(");
    expect(text).toContain("$creator: String!");
    expect(text).toContain("$chainId: Int!");
    expect(text).toContain("where: { creator: $creator, chainId: $chainId }");
    expect(text).toContain("communitiess(");
  });

  it("is paginated and selects ids only", () => {
    expect(text).toContain("$after: String");
    expect(text).toContain("$limit: Int");
    expect(text).toContain("nodes: items { id }");
    expect(text).toContain("pageInfo { endCursor hasNextPage }");
  });
});

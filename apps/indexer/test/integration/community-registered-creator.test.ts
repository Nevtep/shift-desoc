import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

import { communities } from "../../ponder.schema";
import { projectCommunityRegistered } from "../../src/communities/projection";

const createFakeCommunitiesDb = () => {
  const rows: any[] = [];
  const db: any = {
    __rows: rows,
    insert(table: any) {
      if (table !== communities) throw new Error("Unsupported table in fake db");
      return {
        values(row: any) {
          return {
            onConflictDoNothing() {
              if (!rows.some((item) => item.id === row.id)) rows.push({ ...row });
            },
          };
        },
      };
    },
    update(table: any, where: any) {
      if (table !== communities) throw new Error("Unsupported table in fake db");
      return {
        set(update: any) {
          for (let i = 0; i < rows.length; i += 1) {
            if (rows[i].id === where.id) rows[i] = { ...rows[i], ...update };
          }
        },
      };
    },
  };
  return db;
};

const event = {
  args: {
    communityId: 3n,
    name: "Alpha",
    creator: "0xAbC1230000000000000000000000000000000000",
    parentCommunityId: 0n,
  },
  block: { timestamp: 1_700_000_000n },
};

test("community-registered: stores the creator lowercased", async () => {
  const db = createFakeCommunitiesDb();

  await projectCommunityRegistered({ db, network: { chainId: 84532 } }, event);

  expect(db.__rows).toEqual([
    {
      id: 3,
      chainId: 84532,
      name: "Alpha",
      metadataUri: null,
      parentCommunityId: 0,
      creator: "0xabc1230000000000000000000000000000000000",
      createdAt: new Date(1_700_000_000_000),
    },
  ]);
});

test("community-registered: replaying the same log is idempotent", async () => {
  const db = createFakeCommunitiesDb();

  await projectCommunityRegistered({ db, network: { chainId: 84532 } }, event);
  await projectCommunityRegistered({ db, network: { chainId: 84532 } }, event);

  expect(db.__rows).toHaveLength(1);
  expect(db.__rows[0].creator).toBe("0xabc1230000000000000000000000000000000000");
});

test("community-registered: generated GraphQL exposes a creator filter on communities", () => {
  const schema = fs.readFileSync(path.join(process.cwd(), "generated", "schema.graphql"), "utf8");
  const filter = schema.slice(schema.indexOf("input communitiesFilter"));
  expect(filter.slice(0, filter.indexOf("}"))).toContain("  creator: String\n");
});

import {
  cohortConfig,
  emitterMappingActive,
  investorApprovalContracts,
  marketplaceConfig,
  modulePauseState,
  treasuryPauses,
  treasurySafe,
  treasurySafeAddresses,
} from "../../ponder.schema";

const byCommunity = new Set<unknown>([treasurySafe, treasuryPauses, cohortConfig, marketplaceConfig]);
const pkOf = (table: unknown) =>
  table === emitterMappingActive
    ? "emitterAddress"
    : table === modulePauseState
      ? "moduleAddress"
    : table === treasurySafeAddresses
      ? "safe"
      : table === investorApprovalContracts
        ? "address"
        : byCommunity.has(table)
          ? "communityId"
          : "id";

/** Postgres rejects an insert that omits a NOT NULL column without a default; so does the fake. */
const assertNotNull = (table: any, row: Record<string, unknown>) => {
  const columns = table[Symbol.for("drizzle:Columns")];
  if (!columns) throw new Error("table without drizzle columns");
  for (const [name, column] of Object.entries<any>(columns)) {
    if (column.notNull && !column.hasDefault && row[name] == null) throw new Error(`not-null violation: ${name}`);
  }
};

/**
 * In-memory stand-in for Ponder's indexing store (`context.db`): find / insert / update only, no select.
 * Rows live in a Map per table object, keyed by the table's primary key.
 */
export const createFakeDb = () => {
  const tables = new Map<unknown, Map<unknown, any>>();
  const rows = (table: unknown) => {
    if (!tables.has(table)) tables.set(table, new Map());
    return tables.get(table)!;
  };
  const windows: any[] = [];

  const db: any = {
    __rows: (table: unknown) => [...rows(table).values()],
    __getEmitterWindows: (emitter: string) => windows.filter((w) => w.emitterAddress === emitter.toLowerCase()),
    __seedWindow: (w: { emitterAddress: string; communityId: number; moduleKey: string; activeFromBlock?: bigint }) =>
      windows.push({ activeFromBlock: 0n, activeFromLogIndex: 0, activeToBlock: null, ...w, emitterAddress: w.emitterAddress.toLowerCase() }),
    async delete(table: unknown, key: Record<string, unknown>) {
      return rows(table).delete(key[pkOf(table)]);
    },
    async find(table: unknown, key: Record<string, unknown>) {
      return rows(table).get(key[pkOf(table)]) ?? null;
    },
    insert(table: unknown) {
      return {
        values(row: any) {
          assertNotNull(table, row);
          const key = row[pkOf(table)];
          const apply = (mode: "nothing" | "update", patch?: any) => {
            const existing = rows(table).get(key);
            if (!existing) rows(table).set(key, { ...row });
            else if (mode === "update") rows(table).set(key, { ...existing, ...(typeof patch === "function" ? patch(existing) : patch) });
          };
          const p: any = {
            onConflictDoNothing: () => (apply("nothing"), Promise.resolve()),
            onConflictDoUpdate: (patch: any) => (apply("update", patch), Promise.resolve()),
            then: (resolve: any, reject: any) => {
              if (rows(table).has(key)) return Promise.reject(new Error(`duplicate key ${String(key)}`)).then(resolve, reject);
              rows(table).set(key, { ...row });
              return Promise.resolve().then(resolve, reject);
            },
          };
          return p;
        },
      };
    },
    update(table: unknown, key: Record<string, unknown>) {
      return {
        set: async (patch: any) => {
          const existing = rows(table).get(key[pkOf(table)]);
          if (!existing) throw new Error("update of a missing row");
          rows(table).set(key[pkOf(table)], { ...existing, ...(typeof patch === "function" ? patch(existing) : patch) });
        },
      };
    },
  };
  return db;
};

export const fakeEvent = (args: Record<string, unknown>, over: { emitter?: string; block?: number; logIndex?: number; tx?: string; ts?: number } = {}) => ({
  args,
  name: "Event",
  log: { address: over.emitter ?? "0x00000000000000000000000000000000000000aa", logIndex: over.logIndex ?? 0 },
  block: { number: BigInt(over.block ?? 100), timestamp: BigInt(over.ts ?? 1_700_000_000) },
  transaction: { hash: over.tx ?? "0xabc0000000000000000000000000000000000000000000000000000000000001" },
});

import { registry } from "./ponder-stub";

/** Column/value pairs of a drizzle `eq` / `and(eq, ...)` condition (also `lower(col) = x`). Only conjunctions. */
const pairsOf = (condition: any): Array<[string, unknown]> => {
  const pairs: Array<[string, unknown]> = [];
  let column: string | null = null;
  const walk = (node: any) => {
    if (node == null) return;
    if (Array.isArray(node.queryChunks)) return node.queryChunks.forEach(walk);
    if (typeof node === "object" && "table" in node && typeof node.name === "string") return void (column = node.name);
    const isStringChunk = typeof node === "object" && Array.isArray(node.value);
    if (isStringChunk || column === null) return;
    pairs.push([column, typeof node === "object" && "value" in node ? node.value : node]);
    column = null;
  };
  walk(condition);
  return pairs;
};

const same = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Read client for API routes over the rows of `createFakeDb`: select().from().where(); ordering is ignored. */
const readClient = (db: any) => ({
  select: () => ({
    from: (table: unknown) => {
      let rows: any[] = db.__rows(table);
      const query: any = {
        where(condition: unknown) {
          const pairs = pairsOf(condition);
          rows = rows.filter((row) => pairs.every(([column, value]) => same(row[column], value)));
          return query;
        },
        orderBy: () => query,
        limit: (n: number) => ((rows = rows.slice(0, n)), query),
        offset: (n: number) => ((rows = rows.slice(n)), query),
        then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
      };
      return query;
    },
  }),
});

/** Calls a registered GET route and returns its status and JSON body exactly as the wire would carry it. */
export const get = async (path: string, db: any, params: Record<string, string>, query: Record<string, string> = {}) => {
  const route = registry.routes.get(path);
  if (!route) throw new Error(`no route registered for ${path}`);
  return route({
    db: readClient(db),
    req: { param: (name: string) => params[name], query: (name: string) => query[name] },
    json: (body: unknown, status = 200) => ({ status, body: JSON.parse(JSON.stringify(body)) }),
  }) as Promise<{ status: number; body: any }>;
};

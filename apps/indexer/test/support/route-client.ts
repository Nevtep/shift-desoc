import { registry } from "./ponder-stub";

/** Column/value pairs of a drizzle `eq` / `and(eq, ...)` condition (also `lower(col) = x` and `inArray`). Only conjunctions. */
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

const same = (a: unknown, b: unknown): boolean =>
  Array.isArray(b) // inArray(column, values)
    ? b.some((item) => same(a, item !== null && typeof item === "object" && "value" in item ? item.value : item))
    : typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Column and direction of a drizzle `desc(column)` / `asc(column)` / plain column. */
const orderOf = (term: any): { column: string; descending: boolean } | null => {
  if (typeof term?.name === "string") return { column: term.name, descending: false };
  const chunks: any[] = term?.queryChunks ?? [];
  const column = chunks.find((chunk) => chunk && typeof chunk.name === "string" && "table" in chunk)?.name;
  const descending = chunks.some((chunk) => Array.isArray(chunk?.value) && chunk.value.join("").trim() === "desc");
  return column ? { column, descending } : null;
};

/** Read client for API routes over the rows of `createFakeDb`: select().from().where().orderBy().limit().offset(). */
const readClient = (db: any) => ({
  select: () => ({
    from: (table: unknown) => {
      let rows: any[] = db.__rows(table);
      let max = Infinity;
      let skip = 0;
      const query: any = {
        where(condition: unknown) {
          const pairs = pairsOf(condition);
          rows = rows.filter((row) => pairs.every(([column, value]) => same(row[column], value)));
          return query;
        },
        orderBy(...terms: unknown[]) {
          const orders = terms.map(orderOf).filter((order) => order !== null);
          rows = [...rows].sort((a, b) => {
            for (const { column, descending } of orders) {
              if (a[column] === b[column]) continue;
              return a[column] < b[column] === descending ? 1 : -1;
            }
            return 0;
          });
          return query;
        },
        limit: (n: number) => ((max = n), query),
        offset: (n: number) => ((skip = n), query),
        then: (resolve: any, reject: any) => Promise.resolve(rows.slice(skip, skip + max)).then(resolve, reject),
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

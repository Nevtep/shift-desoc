import type { ActivityItem } from "../economy/treasury";

/** Merges offset-keyed activity pages in offset order, dropping repeated ids (offset paging over a live feed can overlap). `null` = nothing loaded yet. */
export function mergeActivityPages(pages: Record<number, ActivityItem[]>): ActivityItem[] | null {
  const offsets = Object.keys(pages).map(Number).sort((a, b) => a - b);
  if (offsets.length === 0) return null;
  const seen = new Set<string>();
  const out: ActivityItem[] = [];
  for (const offset of offsets) {
    for (const item of pages[offset]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

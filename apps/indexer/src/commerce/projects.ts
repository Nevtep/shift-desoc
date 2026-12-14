export function buildProjectId(communityId: number, projectId: bigint): string {
  return `${communityId}:${projectId}`;
}

export function summarizeProjects(projects: Array<{ creator: string }>) {
  return { total: projects.length, creators: new Set(projects.map((p) => p.creator)).size };
}

/** ProjectFactory.ProjectStatus: Draft, Active, Completed, Cancelled. */
export function projectStatusLabel(value: number): "draft" | "active" | "completed" | "cancelled" | "unknown" {
  return (["draft", "active", "completed", "cancelled"] as const)[value] ?? "unknown";
}

export function buildProjectId(communityId: number, projectId: bigint): string {
  return `${communityId}:${projectId}`;
}

export function summarizeProjects(projects: Array<{ creator: string }>) {
  return { total: projects.length, creators: new Set(projects.map((p) => p.creator)).size };
}

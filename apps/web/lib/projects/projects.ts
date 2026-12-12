export type ProjectDto = {
  id: string;
  projectId: string;
  creator: string;
  cid: string;
  token1155: string;
  createdAt: string;
};

export type ProjectsResponse = { communityId: number; summary: { total: number; creators: number }; projects: ProjectDto[] };

export type ProjectInputError = "missing-cid" | "invalid-token" | null;

export function validateProjectInput(input: { cid: string; token1155: string }): ProjectInputError {
  if (!input.cid.trim()) return "missing-cid";
  if (!/^0x[a-fA-F0-9]{40}$/.test(input.token1155.trim())) return "invalid-token";
  return null;
}

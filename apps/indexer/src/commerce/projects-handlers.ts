import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { projects } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { buildProjectId, projectStatusLabel, summarizeProjects } from "./projects";

ponder.on("ProjectFactory:ProjectCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ProjectFactory");
  if (!resolved) return;
  const projectId = BigInt(event.args.id);
  await context.db
    .insert(projects)
    .values({
      id: buildProjectId(resolved.communityId, projectId),
      communityId: resolved.communityId,
      projectId,
      creator: String(event.args.creator).toLowerCase(),
      cid: String(event.args.cid),
      token1155: String(event.args.token1155).toLowerCase(),
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      createdAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

// Extended project record (SHI-287): details and status arrive in their own events right after ProjectCreated.
ponder.on("ProjectFactory:ProjectDetailsSet", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ProjectFactory");
  if (!resolved) return;
  await context.db.update(projects, { id: buildProjectId(resolved.communityId, BigInt(event.args.id)) }).set({
    cid: String(event.args.cid),
    token1155: String(event.args.token1155).toLowerCase(),
    cohortId: BigInt(event.args.cohortId),
    goal: BigInt(event.args.goal),
    links: JSON.stringify(event.args.links),
    status: projectStatusLabel(Number(event.args.status)),
  });
});

ponder.on("ProjectFactory:ProjectStatusChanged", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ProjectFactory");
  if (!resolved) return;
  await context.db
    .update(projects, { id: buildProjectId(resolved.communityId, BigInt(event.args.id)) })
    .set({ status: projectStatusLabel(Number(event.args.newStatus)) });
});

ponder.get("/communities/:communityId/projects", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const all = await c.db.select().from(projects).where(eq(projects.communityId, communityId)).orderBy(desc(projects.projectId));
  return c.json(serialize({ communityId, summary: summarizeProjects(all), projects: all.slice(offset, offset + limit) }));
});

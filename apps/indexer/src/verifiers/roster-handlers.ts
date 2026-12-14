import { ponder } from "@/generated";

import { resolveOrAlert, getEventMeta } from "../discovery/resolve-or-alert";
import { projectVerifierAdded, projectVerifierRemoved } from "./projection";

const meta = (event: any) => {
  const m = getEventMeta(event);
  return { txHash: m.txHash, logIndex: m.logIndex, blockNumber: m.blockNumber, occurredAt: m.timestamp };
};

ponder.on("VerifierElection:VerifierAdded", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectVerifierAdded(context.db, {
    communityId: resolved.communityId,
    verifier: String(event.args.verifier),
    power: BigInt(event.args.power),
    reasonCid: String(event.args.reasonCID),
    ...meta(event),
  });
});

ponder.on("VerifierElection:VerifierRemoved", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectVerifierRemoved(context.db, {
    communityId: resolved.communityId,
    verifier: String(event.args.verifier),
    powerBurned: BigInt(event.args.powerBurned),
    reasonCid: String(event.args.reasonCID),
    ...meta(event),
  });
});

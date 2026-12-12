"use client";

import { VerifierRoster } from "./verifier-roster";
import { useRequiredVerifiers } from "../../hooks/useVerifiers";

export function VerifierRosterContainer({ communityId }: { communityId: number }) {
  const { required } = useRequiredVerifiers(communityId);
  return <VerifierRoster communityId={communityId} requiredVerifiers={required} />;
}

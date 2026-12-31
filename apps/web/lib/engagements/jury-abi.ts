import type { Abi } from "viem";

import engagementsArtifact from "../../abis/Engagements.json" assert { type: "json" };
import juryRandomnessArtifact from "../../abis/JuryRandomness.json" assert { type: "json" };
import registryArtifact from "../../abis/ValuableActionRegistry.json" assert { type: "json" };
import verifierElectionArtifact from "../../abis/VerifierElection.json" assert { type: "json" };
import verifierManagerArtifact from "../../abis/VerifierManager.json" assert { type: "json" };

const JURY_RANDOMNESS_ABI = juryRandomnessArtifact.abi as Abi;
export const VERIFIER_MANAGER_ABI = verifierManagerArtifact.abi as Abi;
export const VERIFIER_ELECTION_ABI = verifierElectionArtifact.abi as Abi;
export const VALUABLE_ACTION_REGISTRY_ABI = registryArtifact.abi as Abi;

const ENGAGEMENTS_ABI = engagementsArtifact.abi as Abi;

/** An ABI plus the errors of the contracts it calls: their reverts come back unchanged, and would be unreadable. */
function withErrorsOf(abi: Abi, ...called: Abi[]): Abi {
  const errors = new Map([abi, ...called].flatMap((each) => each.filter((item) => item.type === "error")).map((error) => [error.name, error]));
  return [...abi.filter((item) => item.type !== "error"), ...errors.values()];
}

/** `Engagements`, to request a jury. */
export const JURY_CALL_ABI = withErrorsOf(ENGAGEMENTS_ABI, VALUABLE_ACTION_REGISTRY_ABI, VERIFIER_MANAGER_ABI, JURY_RANDOMNESS_ABI);
/** `JuryRandomness`, to finish an assignment. */
export const FINISH_ASSIGNMENT_ABI = withErrorsOf(JURY_RANDOMNESS_ABI, ENGAGEMENTS_ABI, VERIFIER_MANAGER_ABI);

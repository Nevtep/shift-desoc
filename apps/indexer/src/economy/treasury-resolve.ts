import { contractModuleKeyAllowlists } from "../discovery/module-key-allowlists";
import { resolveOrAlert } from "../discovery/resolve-or-alert";

/**
 * `resolveOrAlert` accepts a single mapping window even when its module key is not the one the contract expects (for a
 * key that is not of Shift, as older deployments wrote them). The treasury projection moves money figures, so it additionally requires the
 * resolved key to be one of the contract's allowlisted keys: a token that is the membership token of the community must
 * never be booked as the community token.
 */
export const resolveExpectedModule = async (context: any, event: any, contractName: keyof typeof contractModuleKeyAllowlists) => {
  const resolved = await resolveOrAlert(context, event, contractName);
  if (!resolved) return null;
  const allowed = contractModuleKeyAllowlists[contractName];
  if (allowed && allowed.length > 0 && !allowed.includes(resolved.moduleKey as never)) return null;
  return resolved;
};

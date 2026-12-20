import hre from "hardhat";
import settings from "../../apps/web/lib/deploy/jury-vrf.json";
import { assertNotMockVrfWrapper } from "./local-vrf-wrapper";

export type JuryVrf = { wrapper: string; confirmations: number };
export type JuryVrfOverrides = { juryVrfWrapper?: string; juryVrfConfirmations?: number };

const MAX_CONFIRMATIONS = 200;

/** JURY_VRF_WRAPPER and JURY_VRF_CONFIRMATIONS; an empty value counts as unset. */
export function juryVrfOverridesFromEnv(env: Record<string, string | undefined> = process.env): JuryVrfOverrides {
  const confirmations = env.JURY_VRF_CONFIRMATIONS?.trim();
  return {
    juryVrfWrapper: env.JURY_VRF_WRAPPER?.trim() || undefined,
    juryVrfConfirmations: confirmations ? Number(confirmations) : undefined,
  };
}

/** SHI-348: what the settings (or the overrides) say for a chain; undefined when the chain has no Wrapper. */
export function configuredJuryVrf(chainId: number, overrides: JuryVrfOverrides = {}): JuryVrf | undefined {
  const network = (settings.networks as Record<string, JuryVrf | undefined>)[String(chainId)];
  const wrapper = overrides.juryVrfWrapper ?? network?.wrapper;
  const confirmations = overrides.juryVrfConfirmations ?? network?.confirmations ?? 0;
  if (!Number.isInteger(confirmations) || confirmations < 0 || confirmations > MAX_CONFIRMATIONS) {
    throw new Error(`JURY_VRF_CONFIRMATIONS must be a whole number between 0 and ${MAX_CONFIRMATIONS} (got ${confirmations})`);
  }
  if (!wrapper) return undefined;
  if (!hre.ethers.isAddress(wrapper)) throw new Error(`JURY_VRF_WRAPPER is not an address: ${wrapper}`);
  return { wrapper: hre.ethers.getAddress(wrapper), confirmations };
}

/** The Wrapper a deploy on this chain uses. Throws before any transaction when there is none or it has no code. */
export async function resolveJuryVrf(provider: any, overrides: JuryVrfOverrides): Promise<JuryVrf> {
  const chainId = Number((await provider.getNetwork()).chainId);
  const vrf = configuredJuryVrf(chainId, overrides);
  if (!vrf) {
    throw new Error(
      `Chain ${chainId} has no Chainlink VRF wrapper: juries could not be drawn. Add it to ` +
        "apps/web/lib/deploy/jury-vrf.json or set JURY_VRF_WRAPPER.",
    );
  }
  const code = await provider.getCode(vrf.wrapper);
  if (code === "0x") throw new Error(`VRF wrapper ${vrf.wrapper} has no contract code on chain ${chainId}`);
  assertNotMockVrfWrapper(chainId, code);
  return vrf;
}

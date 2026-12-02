export type StableTokenOption = { label: string; address: string };

const STABLE_TOKENS_BY_CHAIN: Record<number, StableTokenOption[]> = {
  84532: [{ label: "USDC (Base Sepolia)", address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }],
  8453: [{ label: "USDC (Base)", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }]
};

export function getStableTokenOptions(chainId: number): StableTokenOption[] {
  return STABLE_TOKENS_BY_CHAIN[chainId] ?? STABLE_TOKENS_BY_CHAIN[84532];
}

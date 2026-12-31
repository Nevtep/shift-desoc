export type ParamChangeDto = {
  id: string;
  paramKey: string;
  kind: "uint" | "bool" | "addressArray";
  value: string;
  blockNumber: string;
  txHash: string;
  timestamp: string;
};

/** bytes32 keys are unreadable in full; keep the head and tail. */
export function shortKey(key: string): string {
  return key.length > 16 ? `${key.slice(0, 10)}…${key.slice(-4)}` : key;
}

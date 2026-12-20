import { createPublicClient, custom, http, type PublicClient } from "viem";

type Provider = { request: (args: { method: string; params?: any }) => Promise<unknown> };

/**
 * SHI-349: the client that scripts/hardhat needs for the reader of the role history, which tells a busy node from a
 * refused range by the errors of viem. viem is a dependency of the Manager only, so the client is made here.
 * It does not repeat requests: the reader does.
 */
export const scriptClient = (node: string | Provider): PublicClient =>
  createPublicClient({ transport: typeof node === "string" ? http(node, { retryCount: 0 }) : custom(node, { retryCount: 0 }) }) as PublicClient;

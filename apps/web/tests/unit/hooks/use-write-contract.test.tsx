import { act, renderHook } from "@testing-library/react";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { parseAbi } from "viem";

vi.unmock("wagmi");
import { WagmiProvider, createConfig, custom, useConnect } from "wagmi";
import { baseSepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";

import { useDeployContract, useWriteContract } from "../../../hooks/useWriteContract";

const WALLET = "0x00000000000000000000000000000000000000A1";
const CALL = { address: "0x00000000000000000000000000000000000000c1", abi: parseAbi(["function pause()"]), functionName: "pause" } as const;

/** The real wagmi, with a wallet on `walletChainId` and the Manager on Base Sepolia. */
async function write(walletChainId: number, request: object = CALL, kind: "call" | "deploy" = "call") {
  const sent: unknown[] = [];
  const provider = {
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      if (method === "eth_chainId") return `0x${walletChainId.toString(16)}`;
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [WALLET];
      if (method === "eth_sendTransaction") return sent.push(params), `0x${"ab".repeat(32)}`;
      throw new Error(`unexpected ${method}`);
    },
    on: () => {},
    removeListener: () => {},
  };
  const config = createConfig({
    chains: [baseSepolia],
    connectors: [injected({ target: () => ({ id: "fake", name: "Fake", provider: provider as never }) })],
    transports: { [baseSepolia.id]: custom(provider as never) },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
  const { result } = renderHook(() => ({ connect: useConnect(), write: useWriteContract(), deploy: useDeployContract() }), { wrapper });
  await act(async () => void (await result.current.connect.connectAsync({ connector: config.connectors[0] })));
  let outcome: unknown;
  await act(async () => {
    const send = kind === "call" ? result.current.write.writeContractAsync : result.current.deploy;
    outcome = await send(request as never).catch((error: unknown) => error);
  });
  return { outcome, sent, error: result.current.write.error };
}

describe("useWriteContract (SHI-349)", () => {
  it("sends when the wallet is on the network of the Manager", async () => {
    const { outcome, sent } = await write(baseSepolia.id);
    expect(outcome).toBe(`0x${"ab".repeat(32)}`);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing when the wallet is on another network, and says which one to use", async () => {
    const { outcome, sent, error } = await write(1);
    expect(sent).toEqual([]);
    expect(String(outcome)).toMatch(/another network.*Base Sepolia.*[Nn]othing was sent/);
    expect(error?.message).toMatch(/another network.*Base Sepolia/);
  });

  it("creates a contract with the same rule (SHI-330)", async () => {
    const NEW_CONTRACT = { abi: parseAbi(["constructor(uint256 x)"]), bytecode: "0x6000", args: [1n] };
    const same = await write(baseSepolia.id, NEW_CONTRACT, "deploy");
    expect(same.outcome).toBe(`0x${"ab".repeat(32)}`);
    expect(same.sent).toEqual([[expect.objectContaining({ data: `0x6000${"1".padStart(64, "0")}` })]]);
    const other = await write(1, NEW_CONTRACT, "deploy");
    expect(other.sent).toEqual([]);
    expect(String(other.outcome)).toMatch(/another network.*Base Sepolia.*[Nn]othing was sent/);
  });

  it("is the only way the Manager writes to a contract", () => {
    const root = path.resolve(__dirname, "../../..");
    const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "components", "hooks", "lib"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((file) => /\.tsx?$/.test(file) && !file.includes(".test.") && file !== "hooks/useWriteContract.ts");
    expect(files.length).toBeGreaterThan(200);
    // sendTransaction and the actions of @wagmi/core would need the same check
    const direct = files.filter((file) =>
      /import[^;]*\b(useWriteContract|useSendTransaction|useSendCalls|useWriteContracts|useDeployContract)\b[^;]*from "wagmi"|from "@?wagmi\/(core|actions)"/.test(readFileSync(path.join(root, file), "utf8")),
    );
    expect(direct).toEqual([]);
  });
});

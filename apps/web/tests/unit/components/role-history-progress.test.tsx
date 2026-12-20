import { act, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RoleHistoryProgress } from "../../../components/home/role-history-progress";
import { readRoleGrants, roleHistoryProgress } from "../../../lib/deploy/role-history";
import { renderWithProviders } from "../utils";

const fast = { percent: 3, minutesLeft: 4, blocksPerQuery: 500, slow: false };
const slow = { percent: 0, minutesLeft: 26, blocksPerQuery: 200, slow: true };

describe("RoleHistoryProgress (SHI-348)", () => {
  it("shows how much of a long read is done, and nothing before or after it", async () => {
    let release = () => undefined as void;
    const waits = new Promise<void>((resolve) => (release = resolve));
    const client = {
      getBlockNumber: async () => 30_000n,
      getBytecode: async () => "0x1234",
      getContractEvents: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint | "latest" }) => {
        if (toBlock === "latest" || toBlock - fromBlock > 10_000n) throw new Error("range too large");
        if (toBlock < 30_000n) await waits;
        return [];
      },
    };
    renderWithProviders(<RoleHistoryProgress />);
    expect(screen.queryByRole("status")).toBeNull();
    const read = readRoleGrants(client as never, { accessManager: `0x${"1".repeat(40)}` });
    expect(await screen.findByRole("status")).toHaveTextContent(/33 ?%/);
    await act(async () => {
      release();
      await read;
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says how long it will take, and what to do when that is too long", () => {
    const get = vi.spyOn(roleHistoryProgress, "get");
    get.mockReturnValue(fast);
    const { unmount } = renderWithProviders(<RoleHistoryProgress />);
    expect(screen.getByRole("status")).toHaveTextContent(/about 4 min/);
    expect(screen.getByRole("status")).not.toHaveTextContent(/RPC/);
    unmount();
    get.mockReturnValue(slow);
    renderWithProviders(<RoleHistoryProgress />);
    expect(screen.getByRole("status")).toHaveTextContent(/about 26 min.*200 blocks.*RPC that serves a larger range/);
    get.mockRestore();
  });
});

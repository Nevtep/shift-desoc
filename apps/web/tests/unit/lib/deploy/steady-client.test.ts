import { HttpRequestError, type PublicClient } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readMany, steadyClient, unansweredReads } from "../../../../lib/deploy/steady-client";

const limited = () => new HttpRequestError({ url: "http://node", status: 429, details: "over rate limit" });
const wrap = (client: object) => steadyClient(client as unknown as PublicClient);
const call = (n: number) => ({ address: "0x1", abi: [], functionName: `f${n}` }) as never;

describe("steadyClient (SHI-348)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = async <T,>(run: Promise<T>) => {
    const done = Promise.allSettled([run]);
    await vi.runAllTimersAsync();
    return (await done)[0];
  };

  it("keeps few reads in flight", async () => {
    let now = 0;
    let most = 0;
    const readContract = vi.fn(async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 10));
      now--;
      return 1;
    });
    const client = wrap({ readContract });
    const result = await settle(Promise.all(Array.from({ length: 200 }, (_, n) => client.readContract(call(n)))));
    expect(result.status).toBe("fulfilled");
    expect(readContract).toHaveBeenCalledTimes(200);
    expect(most).toBeLessThanOrEqual(8);
  });

  it("reads everything from a node that accepts 20 requests per second", async () => {
    const accepted: number[] = [];
    const readContract = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const recent = accepted.filter((at) => Date.now() - at < 1000);
      if (recent.length >= 20) throw limited();
      accepted.push(Date.now());
      return 1;
    });
    const client = wrap({ readContract });
    const result = await settle(Promise.all(Array.from({ length: 200 }, (_, n) => client.readContract(call(n)))));
    expect(result.status).toBe("fulfilled");
    expect(unansweredReads(client)).toBe(0);
  });

  it("never repeats what a contract answered, nor an error that is not of the node", async () => {
    for (const name of ["ContractFunctionRevertedError", "Error"]) {
      const error = Object.assign(new Error("execution failed"), { name, cause: name === "Error" ? undefined : limited() });
      const readContract = vi.fn().mockRejectedValue(error);
      const client = wrap({ readContract });
      expect(await settle(client.readContract(call(1)))).toMatchObject({ status: "rejected", reason: error });
      expect(readContract).toHaveBeenCalledTimes(1);
      expect(unansweredReads(client)).toBe(0);
    }
  });

  it("stops asking a node that does not answer, and counts the reads without an answer", async () => {
    const readContract = vi.fn().mockRejectedValue(limited());
    const client = wrap({ readContract });
    const result = await settle(Promise.allSettled(Array.from({ length: 200 }, (_, n) => client.readContract(call(n)))));
    expect((result as PromiseFulfilledResult<PromiseSettledResult<unknown>[]>).value.every((r) => r.status === "rejected")).toBe(true);
    expect(readContract.mock.calls.length).toBeLessThan(60);
    expect(unansweredReads(client)).toBe(200);
  });

  it("gives up in less than a minute when the node never answers, although a short failure is repeated", async () => {
    const client = wrap({ readContract: vi.fn(() => new Promise<never>(() => undefined)) });
    const started = Date.now();
    let finished = 0;
    const all = Promise.allSettled(Array.from({ length: 50 }, (_, n) => client.readContract(call(n)))).then(() => (finished = Date.now()));
    await vi.runAllTimersAsync();
    await all;
    expect(finished - started).toBeGreaterThan(20_000);
    expect(finished - started).toBeLessThan(60_000);
    expect(unansweredReads(client)).toBe(50);
  });

  it("goes back to several reads at a time after the node recovers", async () => {
    let now = 0;
    let most = 0;
    let calls = 0;
    const readContract = vi.fn(async () => {
      if (++calls <= 8) throw limited();
      if (calls > 150) most = Math.max(most, now + 1);
      now++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      now--;
      return 1;
    });
    const client = wrap({ readContract });
    await settle(Promise.all(Array.from({ length: 400 }, (_, n) => client.readContract(call(n)))));
    expect(most).toBeGreaterThan(4);
  });

  it("is the same client when it is wrapped twice", () => {
    const client = wrap({ readContract: vi.fn() });
    expect(steadyClient(client)).toBe(client);
  });

  describe("readMany", () => {
    const chain = { contracts: { multicall3: { address: "0x2" } } };
    const calls = [call(1), call(2), call(3)];

    it("asks for everything in one request where the chain has multicall", async () => {
      const client = { chain, multicall: vi.fn().mockResolvedValue([1, 2, 3]), readContract: vi.fn() };
      expect(await readMany(wrap(client), calls)).toEqual([1, 2, 3].map((value) => ({ status: "fulfilled", value })));
      expect(client.multicall).toHaveBeenCalledTimes(1);
      expect(client.readContract).not.toHaveBeenCalled();
    });

    it("reads one by one without multicall, or when the group fails, so one bad read does not hide the rest", async () => {
      const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "f2") throw new Error("reverted");
        return functionName;
      });
      for (const client of [{ readContract }, { chain, multicall: vi.fn().mockRejectedValue(new Error("no code")), readContract }]) {
        const result = await readMany(wrap(client), calls);
        expect(result.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
      }
    });
  });
});

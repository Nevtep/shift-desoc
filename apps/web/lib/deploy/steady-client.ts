import type { PublicClient } from "viem";

/**
 * Public nodes limit the requests per second, and a check of a community needs some hundreds of reads. This client keeps
 * few of them in flight and repeats the ones the node did not answer, so a busy node is not taken for a wrong setting.
 */
const MAX_IN_FLIGHT = 8;
const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000];

const UNREAD = " could not be read, try again";
const CONTRACT_ANSWERS = /^(ContractFunctionRevertedError|ContractFunctionZeroDataError|AbiDecoding\w+Error|AbiErrorSignatureNotFoundError)$/;
const NODE_ERRORS = /^(HttpRequestError|TimeoutError|WebSocketRequestError|SocketClosedError|\w*Rpc\w*Error)$/;

function causes(error: unknown): Error[] {
  const found: Error[] = [];
  for (let current = error; current instanceof Error && found.length < 10; current = (current as { cause?: unknown }).cause) found.push(current);
  return found;
}
const contractAnswered = (error: unknown) =>
  causes(error).some(({ name, message }) => CONTRACT_ANSWERS.test(name) || /execution reverted/i.test(message));
/** The node did not answer: a limit, a timeout or a lost connection. Never what a contract answered. */
export const isNodeFailure = (error: unknown) => !contractAnswered(error) && causes(error).some(({ name }) => NODE_ERRORS.test(name));

type State = { inFlight: number; limit: number; waiting: Array<() => void>; pausedUntil: number; down?: unknown; unanswered: number };
const states = new WeakMap<object, State>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function steady<T>(state: State, retries: number, read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    while (state.inFlight >= state.limit) await new Promise<void>((resolve) => state.waiting.push(resolve));
    state.inFlight++;
    try {
      while (!state.down && state.pausedUntil > Date.now()) await sleep(state.pausedUntil - Date.now());
      if (state.down) throw state.down;
      return await read();
    } catch (error) {
      if (!isNodeFailure(error)) throw error;
      if (state.down || attempt >= retries) throw error;
      state.limit = Math.max(1, Math.floor(state.limit / 2));
      state.pausedUntil = Math.max(state.pausedUntil, Date.now() + RETRY_DELAYS_MS[attempt]);
    } finally {
      state.inFlight--;
      state.waiting.shift()?.();
    }
  }
}

/** Use one per check: after a read that no retry could finish, it stops asking the node. */
export function steadyClient<T extends object>(client: T): T {
  if (states.has(client)) return client;
  const state: State = { inFlight: 0, limit: MAX_IN_FLIGHT, waiting: [], pausedUntil: 0, unanswered: 0 };
  const source = client as unknown as Record<string, (args: unknown) => Promise<unknown>>;
  const single = (name: string) => async (args: unknown) => {
    try {
      return await steady(state, RETRY_DELAYS_MS.length, () => source[name](args));
    } catch (error) {
      if (isNodeFailure(error)) {
        state.down ??= error;
        state.unanswered++;
      }
      throw error;
    }
  };
  const wrapped = Object.assign(Object.create(client), {
    readContract: single("readContract"),
    getBytecode: single("getBytecode"),
    // Its reads are repeated one by one when it fails, so it neither counts nor gives the node up
    ...(source.multicall ? { multicall: (args: unknown) => steady(state, 1, () => source.multicall(args)) } : {}),
  }) as T;
  states.set(wrapped, state);
  return wrapped;
}

/** How many reads of this client the node never answered. */
export const unansweredReads = (client: object) => states.get(client)?.unanswered ?? 0;

type ContractRead = Parameters<PublicClient["readContract"]>[0];

/** One request where the chain has multicall; one by one otherwise, or when the group fails. */
export async function readMany(client: Pick<PublicClient, "readContract">, calls: readonly ContractRead[]): Promise<PromiseSettledResult<unknown>[]> {
  const group = client as Partial<Pick<PublicClient, "multicall" | "chain">>;
  if (calls.length > 1 && group.multicall && group.chain?.contracts?.multicall3) {
    try {
      const values = await group.multicall({ contracts: calls as never, allowFailure: false, batchSize: 0 });
      return (values as unknown[]).map((value) => ({ status: "fulfilled", value }));
    } catch {
      // One by one: the rest is still read, and the one that fails is named
    }
  }
  return Promise.allSettled(calls.map((call) => client.readContract(call)));
}

/** The problem of a value without an answer. Only a contract that answers with an error is a wrong setting. */
export const readProblem = (what: string, error: unknown) => (contractAnswered(error) ? `${what}: the contract does not answer it` : what + UNREAD);

/** The first ones and how many more there are. */
export const listProblems = (problems: readonly string[]) =>
  `${problems.slice(0, 5).join("; ")}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ""}`;

/** Wrong settings apart from what could not be read: the second is solved by trying again. */
export function splitUnread(problems: readonly string[]): { wrong: string[]; unread: string[] } {
  return {
    wrong: problems.filter((problem) => !problem.endsWith(UNREAD)),
    unread: problems.filter((problem) => problem.endsWith(UNREAD)).map((problem) => problem.slice(0, -UNREAD.length)),
  };
}

export function describeProblems(label: string, problems: readonly string[]): string {
  const { wrong, unread } = splitUnread(problems);
  return [
    ...(wrong.length > 0 ? [`${label}: ${listProblems(wrong)}`] : []),
    ...(unread.length > 0 ? [`The network node did not answer, so these could not be read, try again: ${listProblems(unread)}`] : []),
  ].join(". ");
}

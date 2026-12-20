import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, graphql } from "msw";
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementSubmitForm } from "../../../components/engagements/engagement-submit-form";
import { renderWithProviders, mockWagmiHooks } from "../utils";
import { server } from "../server";
import { fixtures } from "../mocks/fixtures";
import { buildMockedHooks } from "../mocks/wagmiMock";
import { ENGAGEMENTS, NO_PROVIDER, juryChain, revert, who, type JuryReads } from "../mocks/jury-chain";
import { LOCALE_COOKIE_KEY } from "../../../lib/i18n";
import { getEngagementsUiI18n } from "../../../lib/i18n-engagements-ui";
import abiJson from "../../../abis/Engagements.json";

// The public client keeps its identity across renders, as wagmi's does
const h = vi.hoisted(() => ({ client: null as unknown, write: vi.fn() }));
vi.mock("wagmi", async () => ({
  ...(await vi.importActual<typeof import("wagmi")>("wagmi")),
  useAccount: () => buildMockedHooks().account,
  useChainId: () => buildMockedHooks().chainId,
  useChains: () => buildMockedHooks().chains.map((chain) => ({ ...chain, nativeCurrency: { name: "Coin", symbol: "COIN", decimals: 18 } })),
  useReadContract: () => ({ data: undefined, isLoading: false, isError: false }),
  useWriteContract: () => ({ writeContractAsync: h.write, isPending: false }),
  usePublicClient: () => h.client
}));

vi.mock("../../../lib/contracts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/contracts")>();
  return {
    ...actual,
    getContractConfig: () => ({ address: "0x0000000000000000000000000000000000000001", abi: [] })
  };
});

vi.mock("../../../hooks/useCommunityModules", async () => {
  const json = await import("../../../abis/Engagements.json");
  return {
    useCommunityModules: () => ({
      modules: {
        engagementsManager: "0x0000000000000000000000000000000000000008",
        valuableActionRegistry: "0x0000000000000000000000000000000000000018"
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null
    }),
    COMMUNITY_MODULE_ABIS: {
      engagements: json.default.abi,
      valuableActionRegistry: []
    }
  };
});

const GWEI = 1_000_000_000n;
const ready = () => waitFor(() => expect(screen.getByRole("button", { name: /Submit engagement/i })).toBeEnabled());

beforeEach(() => {
  h.client = juryChain();
  h.write.mockReset().mockResolvedValue("0x1234");
});

describe("EngagementSubmitForm", () => {
  it("disables submit and shows wallet hint when disconnected", () => {
    mockWagmiHooks({ connected: false });

    renderWithProviders(<EngagementSubmitForm />);

    expect(screen.getByRole("button", { name: /Submit engagement/i })).toBeDisabled();
    expect(screen.getByText(/Connect a wallet to submit/i)).toBeInTheDocument();
  });

  it("shows inline validation errors instead of alert()", async () => {
    mockWagmiHooks({ connected: true });
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => undefined);

    renderWithProviders(<EngagementSubmitForm />);

    await userEvent.clear(screen.getByLabelText(/Valuable Action ID/i));
    await userEvent.type(screen.getByLabelText(/Valuable Action ID/i), "abc");
    await userEvent.type(screen.getByLabelText(/Title/i), "Example title");
    await userEvent.type(screen.getByLabelText(/Description/i), "Example description");
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /Submit engagement/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/valid valuable action id/i);
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it("validates the community id and required text inline", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<EngagementSubmitForm />);

    await userEvent.clear(screen.getByLabelText(/Community ID/i));
    await userEvent.type(screen.getByLabelText(/Community ID/i), "0");
    await userEvent.type(screen.getByLabelText(/Title/i), "t");
    await userEvent.type(screen.getByLabelText(/Description/i), "d");
    await ready();
    await userEvent.click(screen.getByRole("button", { name: /Submit engagement/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/valid community id/i);
  });

  it("uploads evidence and shows success on submit", async () => {
    mockWagmiHooks({ connected: true, address: "0x1230000000000000000000000000000000000123" });

    const fetchSpy = vi.spyOn(global, "fetch");

    renderWithProviders(<EngagementSubmitForm />);

    await userEvent.type(screen.getByLabelText(/Valuable Action ID/i), "2");
    await userEvent.type(screen.getByLabelText(/Title/i), "Ship feature");
    await userEvent.type(screen.getByLabelText(/Description/i), "Did the thing");
    await userEvent.type(screen.getByLabelText(/Evidence CIDs/i), "ipfs://cid1,cid2");

    await ready();
    await userEvent.click(screen.getByRole("button", { name: /Submit engagement/i }));

    expect(await screen.findByText(/Transaction: 0x1234/i)).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/ipfs/upload",
      expect.objectContaining({ method: "POST" })
    );

    fetchSpy.mockRestore();
  });

  describe("after the transaction", () => {
    const module = "0x0000000000000000000000000000000000000008";

    function mockReceipt(engagementId: bigint) {
      const abi = abiJson.abi as never;
      const topics = encodeEventTopics({
        abi,
        eventName: "EngagementSubmitted",
        args: {
          engagementId,
          typeId: 2n,
          participant: "0x1230000000000000000000000000000000000123"
        }
      } as never);
      const data = encodeAbiParameters([{ type: "string" }], ["cid"]) as Hex;
      const client = juryChain();
      h.client = client;
      client.waitForTransactionReceipt.mockResolvedValue({
        status: "success",
        logs: [{ address: module, topics, data, blockNumber: 1n, logIndex: 0, transactionIndex: 0 }]
      });
    }

    async function fillAndSubmit() {
      mockWagmiHooks({ connected: true, address: "0x1230000000000000000000000000000000000123" });
      renderWithProviders(<EngagementSubmitForm indexerPollIntervalMs={20} indexerTimeoutMs={300} />);
      await userEvent.clear(screen.getByLabelText(/Community ID/i));
      await userEvent.type(screen.getByLabelText(/Community ID/i), "84532");
      await userEvent.type(screen.getByLabelText(/Valuable Action ID/i), "2");
      await userEvent.type(screen.getByLabelText(/Title/i), "Ship feature");
      await userEvent.type(screen.getByLabelText(/Description/i), "Did the thing");
      await ready();
    await userEvent.click(screen.getByRole("button", { name: /Submit engagement/i }));
    }

    it("shows the tx hash and waits for the indexer, then resolves when the row appears", async () => {
      mockReceipt(50n);
      let calls = 0;
      server.use(
        graphql.query("Engagement", () => {
          calls += 1;
          return HttpResponse.json({
            data: {
              engagement: calls >= 8 ? fixtures.engagement : null,
              jurors: { items: [] }
            }
          });
        })
      );

      await fillAndSubmit();

      expect(await screen.findByText(/Transaction: 0x1234/i)).toBeInTheDocument();
      expect(await screen.findByText(/Confirmed on-chain, waiting for indexer/i)).toBeInTheDocument();
      expect(await screen.findByText(/^Indexed\./)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Open engagement 50/i })).toHaveAttribute(
        "href",
        "/engagements/84532%3A50"
      );
    });

    it("falls back to a chain-read link when the indexer never catches up", async () => {
      mockReceipt(50n);
      server.use(
        graphql.query("Engagement", () =>
          HttpResponse.json({ data: { engagement: null, jurors: { items: [] } } })
        )
      );

      await fillAndSubmit();

      expect(await screen.findByText(/Still not indexed; the chain read is available/i)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /View engagement 50 from the chain/i })).toHaveAttribute(
        "href",
        "/engagements/84532%3A50"
      );
    });
  });

  describe("SHI-337: the limit of open engagements comes from the registry of the contract that receives the work", () => {
    const ENGAGEMENTS = "0x0000000000000000000000000000000000000008";
    const PINNED = "0x0000000000000000000000000000000000000009";
    const registryOf: Record<string, string> = {
      [ENGAGEMENTS]: "0x0000000000000000000000000000000000000018",
      [PINNED]: "0x0000000000000000000000000000000000000019"
    };
    const limits: Record<string, bigint> = { [registryOf[ENGAGEMENTS]]: 1n, [registryOf[PINNED]]: 2n };
    const withOpenEngagements = (open: bigint) => {
      const chain = juryChain({ activeEngagementCounts: open });
      const read = chain.readContract.getMockImplementation()!;
      chain.readContract.mockImplementation(async (request) => {
        if (request.functionName === "actionRegistry") return registryOf[request.address];
        const value = await read(request);
        return request.functionName === "getValuableAction" ? { ...(value as object), maxConcurrent: limits[request.address] } : value;
      });
      h.client = chain;
    };
    const fixed = { communityId: 7, typeId: 3, engagements: PINNED } as const;

    it("replaced modules do not stop work the offer's own contract accepts", async () => {
      mockWagmiHooks({ connected: true });
      withOpenEngagements(1n);
      const { unmount } = renderWithProviders(<EngagementSubmitForm />);
      expect(await screen.findByText(/1.*1/, { selector: "[role=status]" })).toBeInTheDocument();
      unmount();
      renderWithProviders(<EngagementSubmitForm fixed={fixed} />);
      await ready();
      expect(screen.queryByText(/1.*1/, { selector: "[role=status]" })).toBeNull();
    });

    it("the offer's own limit still stops it", async () => {
      mockWagmiHooks({ connected: true });
      withOpenEngagements(2n);
      renderWithProviders(<EngagementSubmitForm fixed={fixed} />);
      expect(await screen.findByText(/2.*2/, { selector: "[role=status]" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Submit engagement/i })).toBeDisabled();
    });
  });

  it("SHI-337: for a work offer the community, the action and the contract are already decided", async () => {
    mockWagmiHooks({ connected: true });
    renderWithProviders(<EngagementSubmitForm fixed={{ communityId: 7, typeId: 3, engagements: "0x0000000000000000000000000000000000000009" }} />);
    expect(screen.queryByLabelText(/Community ID/i)).toBeNull();
    expect(screen.queryByLabelText(/Valuable Action ID/i)).toBeNull();
    expect(screen.getByLabelText(/Title/i)).toBeInTheDocument();
  });
});

describe.each(["es", "en"] as const)("what the jury costs, in %s", (locale) => {
  const all = getEngagementsUiI18n(locale);
  const t = all.juryPrice;
  beforeEach(() => {
    document.cookie = `${LOCALE_COOKIE_KEY}=${locale}; path=/`;
    mockWagmiHooks({ connected: true, address: who(50), chainId: 84532 });
  });
  afterEach(() => {
    document.cookie = `${LOCALE_COOKIE_KEY}=; max-age=0`;
  });
  const button = () => screen.getByRole("button", { name: all.submit.submitButton });
  async function fill() {
    await userEvent.type(screen.getByLabelText(all.submit.titleLabel), "Ship it");
    await userEvent.type(screen.getByLabelText(all.submit.description), "Done");
  }

  it("says the price in the network's currency and what comes back, and pays for it", async () => {
    renderWithProviders(<EngagementSubmitForm />);
    expect(await screen.findByText(t.price("0.000001 COIN"))).toBeInTheDocument();
    expect(screen.getByText(t.payment("0.000002 COIN"))).toBeInTheDocument();
    await fill();
    await userEvent.click(button());
    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    expect(h.write.mock.calls[0][0]).toMatchObject({ address: ENGAGEMENTS, functionName: "submit", value: 2_000n * GWEI, maxFeePerGas: 2n * GWEI });
    expect(h.write.mock.calls[0][0].args[0]).toBe(1n);
  });

  it.each<[string, JuryReads, { balance?: bigint }, string]>([
    ["no provider", { juryRandomness: NO_PROVIDER }, {}, t.noProvider],
    ["too few verifiers, not counting the participant", { getEligibleVerifiers: [[who(1), who(2), who(50)], []] }, {}, t.fewVerifiers(3, 2)],
    ["too many verifiers", { MAX_CANDIDATES: 4n }, {}, t.tooManyVerifiers(5, 4)],
    ["a panel too big for the provider", { juryPrice: revert("CallbackGasTooHigh", [3n, 2n]) }, {}, t.panelTooBig(3)],
    ["an action that does not exist", { getValuableAction: revert("InvalidValuableAction", [1n]) }, {}, t.unknownAction],
    ["a balance that is not enough", {}, { balance: 1_999n * GWEI }, t.lowBalance("0.000002 COIN")],
  ])("%s: says it before signing and does not let it be sent", async (_name, reads, wallet, text) => {
    h.client = juryChain(reads, wallet);
    renderWithProviders(<EngagementSubmitForm />);
    expect(await screen.findByText(text, { exact: false })).toBeInTheDocument();
    expect(button()).toBeDisabled();
  });

  it("a price that cannot be read is not free: it can be asked again", async () => {
    const client = juryChain({ juryPrice: new Error("rpc") });
    h.client = client;
    renderWithProviders(<EngagementSubmitForm />);
    expect(await screen.findByText(t.unread, { exact: false })).toBeInTheDocument();
    expect(button()).toBeDisabled();
    client.state.reads.juryPrice = 5_000n;
    await userEvent.click(screen.getByRole("button", { name: t.retry }));
    await waitFor(() => expect(button()).toBeEnabled());
  });

  it("the person cancels in the wallet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.write.mockRejectedValue(Object.assign(new Error("x"), { shortMessage: "User rejected the request." }));
    renderWithProviders(<EngagementSubmitForm />);
    await fill();
    await waitFor(() => expect(button()).toBeEnabled());
    await userEvent.click(button());
    expect(await screen.findByRole("alert")).toHaveTextContent(all.juryErrors.cancelled);
  });
});

it("SHI-348: the work of an offer is paid to the offer's own contract", async () => {
  mockWagmiHooks({ connected: true, address: who(50), chainId: 84532 });
  const client = juryChain();
  h.client = client;
  const engagements = "0x0000000000000000000000000000000000000009" as const;
  const onSubmitted = vi.fn();
  renderWithProviders(<EngagementSubmitForm fixed={{ communityId: 7, typeId: 3, engagements, onSubmitted }} />);
  await userEvent.type(screen.getByLabelText(/Title/i), "Painted");
  await userEvent.type(screen.getByLabelText(/Description/i), "Two coats");
  await ready();
  await userEvent.click(screen.getByRole("button", { name: /Submit engagement/i }));
  await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
  expect(h.write.mock.calls[0][0]).toMatchObject({ address: engagements, functionName: "submit", value: 2_000n * GWEI });
  expect(client.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: engagements, functionName: "juryPrice", args: [3n, GWEI] }));
});

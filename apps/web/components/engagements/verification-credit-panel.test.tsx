import { graphql, HttpResponse } from "msw";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { ContractFunctionExecutionError, ContractFunctionRevertedError } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EngagementDetail } from "./engagement-detail";
import { VerificationCreditPanel } from "./verification-credit-panel";
import abiJson from "../../abis/Engagements.json";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { server } from "../../tests/unit/server";
import { fixtures } from "../../tests/unit/mocks/fixtures";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as const;
const JUROR = "0x00000000000000000000000000000000000000A1" as const;
const OTHER = "0x00000000000000000000000000000000000000b2" as const;
const HASH = `0x${"ab".repeat(32)}`;

const h = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  modules: { current: null as null | { modules: unknown; isError: boolean } },
  /** Used while `modules` is null */
  realModules: (() => undefined) as (params: object) => unknown,
  simulate: vi.fn(),
  write: vi.fn(),
  receipt: vi.fn(),
}));

vi.mock("../../hooks/useCommunityModules", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useCommunityModules")>();
  h.realModules = actual.useCommunityModules;
  return {
    ...actual,
    useCommunityModules: (params: object) =>
      h.modules.current ? { ...h.modules.current, isLoading: false, isFetching: false, error: null, refetch: () => {} } : h.realModules(params),
  };
});

const client = {
  readContract: async ({ functionName }: { functionName: string }) => {
    const answer = h.answers[functionName];
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error(`unexpected read ${functionName}`);
    return answer;
  },
  getBlock: async () => ({ timestamp: 1_000_000n }),
  simulateContract: h.simulate,
  waitForTransactionReceipt: h.receipt,
};

vi.mock("wagmi", async () => ({
  ...(await vi.importActual<typeof import("wagmi")>("wagmi")),
  useAccount: () => buildMockedHooks().account,
  useChainId: () => buildMockedHooks().chainId,
  useWriteContract: () => ({ writeContractAsync: h.write, isPending: false, error: null }),
  useReadContract: () => ({ data: undefined, isLoading: false, isError: false, refetch: async () => undefined }),
  usePublicClient: () => client,
}));

const t = getEngagementsUiI18n("en").verificationCredit;
const claimButton = () => screen.findByRole("button", { name: t.claim });
const closeButton = () => screen.findByRole("button", { name: t.close });

beforeEach(() => {
  h.answers = {
    getEngagement: [200n, OTHER, "cid", 1, 1n, 2n, [JUROR, OTHER], 2, 1, true],
    isFinal: true,
    verificationAction: 7n,
    verificationFinalized: false,
    verificationClaimed: false,
    appealOf: 0n,
    getJurorVote: [true, true],
    actionRegistry: OTHER,
    getValuableAction: { membershipTokenReward: 10 },
    membershipToken: OTHER,
    paramController: OTHER,
    getUint256: 0n,
    VERIFICATION_EPOCH: 2_592_000n,
    verificationCreditsInEpoch: 0n,
    issuancePaused: false,
  };
  h.modules.current = { modules: { engagementsManager: ENGAGEMENTS }, isError: false };
  h.simulate.mockReset().mockResolvedValue({});
  h.write.mockReset().mockResolvedValue(HASH);
  h.receipt.mockReset().mockResolvedValue({ status: "success" });
  mockWagmiHooks({ connected: true, address: JUROR });
});

const show = () => renderWithProviders(<VerificationCreditPanel communityId={84532} engagementId={50} />);

describe("VerificationCreditPanel (SHI-354)", () => {
  it("says that the reward is in tokens (SHI-356)", () => {
    const es = getEngagementsUiI18n("es").verificationCredit;
    expect(t.receives(10)).toContain("the membership reward of the verification action: 10 tokens.");
    expect(t.receives(1)).toContain(": 1 token.");
    expect(es.receives(10)).toContain("la recompensa de membresía de la acción de verificación: 10 tokens.");
    expect(es.receives(1)).toContain(": 1 token.");
    expect(t.receives(0)).not.toContain("token");
  });

  it("lets an eligible juror claim once and does not offer it again, even if the node is late", async () => {
    show();
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
    expect(screen.getByText(t.receives(10))).toBeInTheDocument();
    await userEvent.click(await claimButton());

    expect(await screen.findByText(new RegExp(HASH))).toBeInTheDocument();
    const call = { address: ENGAGEMENTS, abi: abiJson.abi, functionName: "claimVerificationCredit", args: [50n] };
    expect(h.simulate).toHaveBeenCalledWith({ ...call, account: JUROR });
    expect(h.write).toHaveBeenCalledWith(expect.objectContaining({ ...call, chainId: 84532 }));
    // `verificationClaimed` still answers false here
    expect(await claimButton()).toBeDisabled();
    expect(screen.getByText(t.blocked.alreadyClaimed)).toBeInTheDocument();
  });

  it("does not carry the claim of one juror over to the next wallet", async () => {
    function Host() {
      const [, again] = useState(0);
      return (
        <>
          <button onClick={() => again((n) => n + 1)}>switch wallet</button>
          <VerificationCreditPanel communityId={84532} engagementId={50} />
        </>
      );
    }
    renderWithProviders(<Host />);
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
    await userEvent.click(await claimButton());
    expect(await screen.findByText(t.blocked.alreadyClaimed)).toBeInTheDocument();
    mockWagmiHooks({ connected: true, address: OTHER });
    await userEvent.click(screen.getByRole("button", { name: "switch wallet" }));
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
    expect(screen.queryByText(new RegExp(HASH))).not.toBeInTheDocument();
  });

  it.each([
    ["creditsDisabled", { verificationAction: 0n }],
    ["notFinal", { isFinal: false }],
    ["alreadyClaimed", { verificationClaimed: true }],
    ["notJuror", { getEngagement: [200n, OTHER, "cid", 1, 1n, 2n, [OTHER], 2, 1, true] }],
    ["didNotVote", { getJurorVote: [false, false] }],
    ["votedAgainst", { getJurorVote: [true, false] }],
    ["limitReached", { verificationCreditsInEpoch: 10n }],
    ["issuancePaused", { issuancePaused: true }],
  ] as const)("shows why the claim is not available: %s", async (reason, over) => {
    Object.assign(h.answers, over);
    show();
    expect((await screen.findAllByText(t.blocked[reason])).length).toBeGreaterThan(0);
    expect(await claimButton()).toBeDisabled();
  });

  it("lets anyone close a final verification, and says that it applies no sanction", async () => {
    mockWagmiHooks({ connected: true, address: "0x00000000000000000000000000000000000000C3" });
    show();
    await waitFor(async () => expect(await closeButton()).toBeEnabled());
    expect(await claimButton()).toBeDisabled();
    expect(screen.getByText(t.closeHint)).toBeInTheDocument();
    expect(t.closeHint).toMatch(/only informs.*no sanction/i);
    await userEvent.click(await closeButton());
    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    expect(h.write.mock.calls[0][0]).toMatchObject({ address: ENGAGEMENTS, functionName: "finalizeVerification", args: [50n] });
    expect(await screen.findByText(t.alreadyClosed)).toBeInTheDocument();
    expect(await closeButton()).toBeDisabled();
  });

  it("shows why it cannot be closed", async () => {
    h.answers.verificationFinalized = true;
    const { unmount } = show();
    expect(await screen.findByText(t.alreadyClosed)).toBeInTheDocument();
    expect(await closeButton()).toBeDisabled();
    unmount();
    h.answers.verificationFinalized = false;
    h.answers.isFinal = false;
    show();
    expect(await screen.findAllByText(t.blocked.notFinal)).toHaveLength(2);
    expect(await closeButton()).toBeDisabled();
  });

  it("asks for a wallet and enables nothing without one", async () => {
    mockWagmiHooks({ connected: false });
    show();
    expect(await screen.findByText(t.receives(10))).toBeInTheDocument();
    expect(await claimButton()).toBeDisabled();
    expect(await closeButton()).toBeDisabled();
    expect(screen.getAllByText(/Connect a wallet/i).length).toBeGreaterThan(0);
  });

  it.each(["isFinal", "verificationFinalized", "verificationClaimed", "getJurorVote", "verificationAction", "getUint256"])(
    "enables nothing when %s cannot be read, and reads again on request",
    async (functionName) => {
      const answer = h.answers[functionName];
      h.answers[functionName] = new Error("RPC down");
      show();
      expect(await screen.findByText(t.unread)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t.claim })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t.close })).not.toBeInTheDocument();
      h.answers[functionName] = answer;
      await userEvent.click(screen.getByRole("button", { name: t.retry }));
      await waitFor(async () => expect(await claimButton()).toBeEnabled());
    },
  );

  it("enables nothing when the contract of the community cannot be found", async () => {
    h.modules.current = { modules: null, isError: true };
    show();
    expect(await screen.findByText(t.unread)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t.claim })).not.toBeInTheDocument();
  });

  it("looks for the contract again on Retry, when that was what failed", async () => {
    localStorage.clear();
    h.modules.current = null;
    h.answers.getCommunityModules = new Error("RPC down");
    show();
    expect(await screen.findByText(t.unread)).toBeInTheDocument();
    h.answers.getCommunityModules = { engagementsManager: ENGAGEMENTS };
    await userEvent.click(screen.getByRole("button", { name: t.retry }));
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
  });

  it("leaves closing available while the issue of SBTs is paused", async () => {
    h.answers.issuancePaused = true;
    show();
    await waitFor(async () => expect(await closeButton()).toBeEnabled());
    expect(await claimButton()).toBeDisabled();
  });

  it("says that the contract refuses the claim, and leaves closing available", async () => {
    const call = { abi: [], functionName: "claimVerificationCredit" };
    h.simulate.mockRejectedValue(new ContractFunctionExecutionError(new ContractFunctionRevertedError({ ...call, message: "execution reverted" }), call));
    show();
    expect(await screen.findByText(t.blocked.refused)).toBeInTheDocument();
    expect(await claimButton()).toBeDisabled();
    expect(await closeButton()).toBeEnabled();
  });

  it("stops offering the actions when a later read fails", async () => {
    show();
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
    h.answers.isFinal = new Error("RPC down");
    // Closing reads again
    await userEvent.click(await closeButton());
    expect(await screen.findByText(t.unread)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t.claim })).not.toBeInTheDocument();
  });

  it("sends nothing when the contract would refuse", async () => {
    show();
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
    h.simulate.mockRejectedValue(new Error("AlreadyClaimed()"));
    await userEvent.click(await claimButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("AlreadyClaimed");
    expect(h.write).not.toHaveBeenCalled();
  });

  it.each(["es", "en"] as const)("speaks of informing, never of punishing (%s)", (locale) => {
    const texts = JSON.stringify(Object.values(getEngagementsUiI18n(locale).verificationCredit));
    expect(texts).not.toMatch(/slash|\bfined?\b|penalt|multa|castig|penaliz/i);
  });
});

describe("where the verification credit is", () => {
  it("is in the engagement detail", async () => {
    renderWithProviders(<EngagementDetail engagementId={fixtures.engagement.id} />);
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
  });

  it("is there too while the indexer does not have the engagement", async () => {
    server.use(graphql.query("Engagement", () => HttpResponse.json({ data: { engagement: null, jurors: { items: [] }, appeals: { items: [] } } })));
    h.answers.getEngagement = [200n, OTHER, "cid", 1, 1n, 2n, [JUROR], 2, 1, true];
    vi.spyOn(await import("../../hooks/useEngagementChainState"), "useEngagementChainState").mockReturnValue({
      chain: { valuableActionId: 200, participant: OTHER, evidenceCid: "cid", status: "APPROVED", createdAt: new Date(0), verifyDeadline: new Date(0), jurors: [JUROR], approvals: 2, rejections: 1, resolved: true },
      isLoading: false,
      isError: false,
      refetch: async () => undefined,
    } as never);
    renderWithProviders(<EngagementDetail engagementId="84532:999" />);
    await waitFor(async () => expect(await claimButton()).toBeEnabled());
  });
});

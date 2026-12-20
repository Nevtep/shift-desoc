import { HttpResponse, http } from "msw";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JuryStatus } from "./jury-status";
import type { ChainEngagement } from "../../lib/engagements/chain-state";
import { LOCALE_COOKIE_KEY } from "../../lib/i18n";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { ENGAGEMENTS, RANDOMNESS, juryChain, revert, who } from "../../tests/unit/mocks/jury-chain";
import { apiBaseUrl } from "../../tests/unit/mocks/handlers";
import { buildMockedHooks } from "../../tests/unit/mocks/wagmiMock";
import { server } from "../../tests/unit/server";
import { mockWagmiHooks, renderWithProviders } from "../../tests/unit/utils";

const h = vi.hoisted(() => ({ chain: null as unknown, client: null as unknown, write: vi.fn(), refetch: vi.fn() }));

vi.mock("../../hooks/useEngagementChainState", () => ({
  useEngagementChainState: (p: { enabled: boolean }) => ({ chain: p.enabled ? h.chain : null, refetch: h.refetch })
}));
vi.mock("../../hooks/useCommunityModules", async (original) => ({
  ...(await original<typeof import("../../hooks/useCommunityModules")>()),
  useCommunityModules: () => ({ modules: { engagementsManager: ENGAGEMENTS } })
}));
vi.mock("wagmi", async () => ({
  ...(await vi.importActual<typeof import("wagmi")>("wagmi")),
  useAccount: () => buildMockedHooks().account,
  useChainId: () => buildMockedHooks().chainId,
  useWriteContract: () => ({ writeContractAsync: h.write }),
  usePublicClient: () => h.client
}));

const MINUTE = 60_000;
const DAY = 86_400_000;
const chain = (over: Partial<ChainEngagement> = {}) => ({
  valuableActionId: 1, participant: who(9), evidenceCid: "c", status: "PENDING", createdAt: new Date(), verifyDeadline: new Date(Date.now() + DAY), jurors: [], approvals: 0, rejections: 0, resolved: false, ...over
});
const serve = (status: string | null, engagementsAddress: string = ENGAGEMENTS) =>
  server.use(
    http.get(`${apiBaseUrl}/communities/7/engagements/12/jury`, () =>
      HttpResponse.json({ selection: null, jurors: [], juryRequest: status && { engagementsAddress, randomness: RANDOMNESS, requestId: "77", status } })
    )
  );
const show = (props: Partial<React.ComponentProps<typeof JuryStatus>> = {}) => renderWithProviders(<JuryStatus communityId={7} engagementId={12} status="PENDING" {...props} />);

beforeEach(() => {
  h.chain = chain();
  h.client = juryChain();
  h.write.mockReset().mockResolvedValue("0xfeed");
  h.refetch.mockReset();
  mockWagmiHooks({ connected: true, address: who(50) });
  serve("WAITING_NUMBER");
});
afterEach(() => {
  document.cookie = `${LOCALE_COOKIE_KEY}=; max-age=0`;
});

describe.each(["es", "en"] as const)("JuryStatus in %s", (locale) => {
  const t = getEngagementsUiI18n(locale).juryStatus;
  beforeEach(() => {
    document.cookie = `${LOCALE_COOKIE_KEY}=${locale}; path=/`;
  });
  const region = () => screen.findByRole("region", { name: t.title });

  it("drawing: nothing to do, and what happens if it never arrives", async () => {
    show();
    expect(await region()).toHaveTextContent(t.waiting);
    expect(screen.getByText(t.waitUntil((h.chain as ChainEngagement).verifyDeadline.toLocaleString()))).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("drawing for longer than usual", async () => {
    h.chain = chain({ createdAt: new Date(Date.now() - 6 * MINUTE) });
    show();
    expect(await region()).toHaveTextContent(t.late);
  });

  it("voting: the jurors and the time they have left", async () => {
    const verifyDeadline = new Date(Date.now() + 2 * DAY + 3 * 60 * MINUTE + 30_000);
    h.chain = chain({ jurors: [who(1), who(2)], verifyDeadline });
    show();
    expect(await region()).toHaveTextContent(t.timeLeft("2 d 3 h", verifyDeadline.toLocaleString()));
    expect(screen.getByTitle(who(1))).toBeInTheDocument();
    expect(screen.getByTitle(who(2))).toBeInTheDocument();
  });

  it("the vote is over", async () => {
    const verifyDeadline = new Date(Date.now() - 1);
    h.chain = chain({ jurors: [who(1)], verifyDeadline });
    show();
    expect(await region()).toHaveTextContent(t.voteOver(verifyDeadline.toLocaleString()));
  });

  it("the window ended without a jury: what happened and what can be done", async () => {
    h.chain = chain({ verifyDeadline: new Date(Date.now() - 1) });
    show();
    const text = (await region()).textContent;
    for (const part of [t.ended, t.endedNext, t.workOffer]) expect(text).toContain(part);
  });

  it("closed without a jury: until when to appeal, after it, and once appealed", async () => {
    const at = (ago: number) => new Date(Date.now() - ago).toISOString();
    const until = (iso: string) => new Date(new Date(iso).getTime() + 7 * DAY).toLocaleString();
    const open = at(DAY);
    const first = show({ status: "REJECTED", resolvedAt: open });
    expect(await region()).toHaveTextContent(t.canAppeal(until(open)));
    expect(await region()).toHaveTextContent(t.closed);
    first.unmount();
    const over = at(8 * DAY);
    const second = show({ status: "REJECTED", resolvedAt: over });
    expect(await region()).toHaveTextContent(t.appealOver(until(over)));
    second.unmount();
    show({ status: "REJECTED", resolvedAt: open, appealed: true });
    expect(await region()).not.toHaveTextContent(t.canAppeal(until(open)));
  });

  it("the number arrived: anyone assigns the jury in the provider that got the request", async () => {
    serve("NUMBER_RECEIVED");
    show();
    expect(await screen.findByText(t.numberReceived)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: t.recover }));
    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    expect(h.write.mock.calls[0][0]).toMatchObject({ address: RANDOMNESS, functionName: "finishAssignment", args: [77n] });
    expect(await screen.findByText(t.recovered)).toBeInTheDocument();
    expect(h.refetch).toHaveBeenCalled();
  });

  it("the contract refuses it between showing the button and pressing it", async () => {
    serve("NUMBER_RECEIVED");
    const client = juryChain();
    h.client = client;
    show();
    const button = await screen.findByRole("button", { name: t.recover });
    client.simulateContract.mockRejectedValue(revert("NothingToFinish", [77n]));
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(getEngagementsUiI18n(locale).juryErrors.NothingToFinish);
    expect(h.write).not.toHaveBeenCalled();
  });
});

describe("JuryStatus", () => {
  it.each(["WAITING_NUMBER", "ASSIGNED", "CLOSED_WITHOUT_JURY", null])("offers no recovery with the request in %s", async (status) => {
    serve(status);
    show();
    await screen.findByRole("region", { name: "Jury" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers no recovery while the contract would refuse it", async () => {
    serve("NUMBER_RECEIVED");
    h.client = { ...juryChain(), simulateContract: vi.fn().mockRejectedValue(revert("NothingToFinish", [77n])) };
    show();
    expect(await screen.findByText(getEngagementsUiI18n("en").juryStatus.notYet)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("uses the request of the contract that holds the engagement, not one with the same id in another", async () => {
    serve("NUMBER_RECEIVED", who(77));
    const first = show();
    await screen.findByRole("region", { name: "Jury" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("button")).toBeNull();
    first.unmount();
    show({ engagements: who(77) });
    expect(await screen.findByRole("button", { name: "Assign the jury" })).toBeInTheDocument();
  });

  it("after the window the number can still be used until somebody closes it", async () => {
    serve("NUMBER_RECEIVED");
    h.chain = chain({ verifyDeadline: new Date(Date.now() - 1) });
    show();
    expect(await screen.findByRole("button", { name: "Assign the jury" })).toBeInTheDocument();
  });

  it("shows nothing without a chain read, or once decided by a jury", () => {
    h.chain = null;
    show();
    show({ status: "APPROVED" });
    show({ status: "REJECTED", indexedJurorCount: 3 });
    expect(screen.queryByRole("region")).toBeNull();
  });
});

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";

import { LOCALE_COOKIE_KEY } from "../../../lib/i18n";
import { getWorkOffersI18n } from "../../../lib/i18n-work-offers";
import { formatTimestamp } from "../../../lib/treasury/format";
import type { OfferState } from "../../../lib/work-offers/read-offer";
import type { WorkOfferDto, WorkOfferEventDto } from "../../../lib/work-offers/offer";
import { WriteFailedError, WriteRejectedError } from "../../../lib/admin/write-surface";
import { server } from "../server";
import { mockWagmiHooks, renderWithProviders } from "../utils";
import { DAY, FUNDER, MODULE, NOW, OTHER, SAFE, WORKER, facts, offerIn, viewer } from "./helpers";

const net = vi.hoisted(() => ({
  state: undefined as unknown,
  stateError: false,
  record: { offer: null as unknown, history: null as unknown, isLoading: false, isMissing: false, isError: false },
  module: { address: undefined as string | undefined, isLoading: false, isError: false },
  deliverable: [] as unknown,
  surfaces: [] as Array<{ target?: string; functionName: string }>,
  execute: undefined as unknown as ReturnType<typeof import("vitest").vi.fn>,
}));

vi.mock("../../../hooks/useWorkOffers", async (original) => ({
  ...(await original<object>()),
  useWorkOffersModule: () => net.module,
  useWorkOfferRecord: () => ({ ...net.record, refetch: () => undefined }),
  useOfferState: (_c: number, _m: string, _o: bigint, enabled: boolean) => ({ state: enabled ? net.state : undefined, isLoading: false, isError: enabled && net.stateError, refetch: () => undefined }),
  useDeliverable: () => ({ engagements: net.deliverable, isLoading: false, isError: false, refetch: () => undefined }),
  useCurrencies: () => ({ "0x00000000000000000000000000000000000000c1": { decimals: 6, symbol: "USDC" } }),
}));
vi.mock("../../../hooks/useValuableActionCatalog", () => ({ useValuableActionCatalog: () => ({ items: [{ actionId: 3, title: "Paint", isActive: true }], isLoading: false, isError: false }) }));
vi.mock("../../../components/engagements/engagement-submit-form", () => ({
  EngagementSubmitForm: (props: { fixed?: object }) => <div data-testid="submit-form">{JSON.stringify(props.fixed)}</div>,
}));
vi.mock("../../../hooks/useWriteSurface", () => ({
  useWriteSurface: (input: { target?: string; functionName: string }) => {
    net.surfaces.push(input);
    return { surface: { kind: "direct" }, execute: (...args: unknown[]) => net.execute(input.functionName, ...args) };
  },
}));

import { OfferDetail } from "../../../components/work-offers/offer-detail";

const t = getWorkOffersI18n("en");
const when = (s: number) => formatTimestamp(s, "en");
const action = { active: true, nextAllowed: 0, openEngagements: 0, maxConcurrent: 2, panelSize: 3, eligibleVerifiers: 5, isVerifier: false };

function show(status: Parameters<typeof offerIn>[0], who: Address | null, over: { offer?: object; facts?: object; viewer?: object; state?: Partial<OfferState> } = {}) {
  mockWagmiHooks({ connected: who !== null, address: who ?? undefined, chainId: 84532 });
  net.state = {
    offer: offerIn(status, over.offer),
    facts: facts(who ? viewer(who, over.viewer) : null, over.facts),
    action,
    fee: 2_000_000_000_000_000n,
    permitsUnknown: false,
    ...over.state,
  } satisfies OfferState;
  return renderWithProviders(<OfferDetail communityId={1} moduleAddress={MODULE} offerId={4n} />);
}
const button = (name: string) => screen.queryByRole("button", { name });
const next = () => screen.getByTestId("next-step").textContent!;

beforeEach(() => {
  net.state = undefined;
  net.stateError = false;
  net.record = { offer: null, history: null, isLoading: false, isMissing: false, isError: false };
  net.module = { address: MODULE, isLoading: false, isError: false };
  net.deliverable = [];
  net.surfaces = [];
  net.execute = vi.fn(async () => ({ txHash: "0xabc" }));
  server.use(
    http.get("*/api/ipfs/:cid", () => HttpResponse.json({ cid: "desc", type: "workOffer", version: "1", data: { type: "workOffer", title: "Paint the hall", bodyMarkdown: "x", version: "1" }, html: { body: "<p>Two coats</p>" }, retrievedAt: "" })),
    http.post("*/api/ipfs/upload", () => HttpResponse.json({ cid: "uploaded" }))
  );
});
afterEach(() => {
  document.cookie = `${LOCALE_COOKIE_KEY}=; max-age=0`;
});

describe("OfferDetail", () => {
  it("shows the terms, what has to be done and what comes next, without a wallet", async () => {
    show("OPEN", null);
    expect(await screen.findByText("Two coats")).toBeInTheDocument();
    const terms = screen.getByTestId("offer-terms").textContent!;
    expect(terms).toContain("250 USDC");
    expect(terms).toContain("Paint");
    expect(terms).toContain(t.days(7));
    expect(terms).toContain(t.detail.anyMember);
    expect(next()).toContain(`${t.who.member} ${t.steps.take}`);
    expect(screen.getByText(t.detail.connect)).toBeInTheDocument();
    expect(button(t.actions.take)).toBeNull();
  });

  it("a member takes the offer in the offer's own contract", async () => {
    show("OPEN", OTHER);
    await userEvent.click(button(t.actions.take)!);
    expect(net.execute).toHaveBeenCalledWith("take", [4n], expect.objectContaining({ waitForReceipt: true }));
    expect(net.surfaces.find((s) => s.functionName === "take")).toMatchObject({ target: MODULE, unrestricted: true });
    expect(await screen.findByText(/0xabc/)).toBeInTheDocument();
  });

  it("warns before taking and waits for the person to accept it", async () => {
    show("OPEN", OTHER, { state: { action: { ...action, nextAllowed: NOW + 8 * DAY, eligibleVerifiers: 1 } } });
    const warnings = screen.getByTestId("take-warnings").textContent!;
    expect(warnings).toContain(t.warnings.cooldownPast(when(NOW + 8 * DAY)));
    expect(warnings).toContain(t.warnings.fewVerifiers(3, 1));
    expect(button(t.actions.take)).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: t.warnings.confirm }));
    expect(button(t.actions.take)).toBeEnabled();
  });

  it("says why the person cannot take it, with the reason the indexer knows", () => {
    net.record.offer = { cannotTakeAgain: [{ account: OTHER, reason: "MISSED_DEADLINE", at: "" }] } as Partial<WorkOfferDto>;
    show("OPEN", OTHER, { viewer: { cannotTakeAgain: true, heldTask: 2n } });
    const blockers = screen.getByTestId("take-blockers");
    expect(blockers.textContent).toContain(t.blockers.MISSED_DEADLINE);
    expect(blockers.textContent).toContain(t.blockers.holdsTask);
    expect(within(blockers).getByRole("link", { name: t.blockers.holdsTaskLink })).toHaveAttribute("href", `/communities/1/coordination/work-offers/${MODULE}/2`);
    expect(button(t.actions.take)).toBeNull();
  });

  it("the funder chooses a worker, opens it to any member, or cancels", async () => {
    show("OPEN", FUNDER);
    const form = screen.getByRole("form", { name: t.actions.chooseWorker });
    const input = within(form).getByLabelText(t.actions.worker);
    await userEvent.type(input, "0x12");
    await userEvent.click(within(form).getByRole("button", { name: t.actions.chooseWorker }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(t.actions.invalidAddress);
    await userEvent.clear(input);
    await userEvent.type(input, FUNDER);
    await userEvent.click(within(form).getByRole("button", { name: t.actions.chooseWorker }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(t.actions.workerIsFunder);
    expect(net.execute).not.toHaveBeenCalled();
    await userEvent.clear(input);
    await userEvent.type(input, WORKER);
    await userEvent.click(within(form).getByRole("button", { name: t.actions.chooseWorker }));
    await waitFor(() => expect(net.execute).toHaveBeenCalledWith("chooseWorker", [4n, WORKER, 0n], expect.anything()));
    await userEvent.click(button(t.actions.cancel)!);
    await waitFor(() => expect(net.execute).toHaveBeenCalledWith("cancel", [4n, 0n], expect.anything()));
  });

  it("the worker submits the work for this action and delivers one of the engagements that fit", async () => {
    net.deliverable = [{ engagementId: 14n, status: "PENDING", resolved: false }, { engagementId: 12n, status: "REJECTED", resolved: true }];
    show("TAKEN", WORKER);
    expect(next()).toContain(t.detail.until(when(NOW + DAY)));
    await userEvent.click(button(t.actions.deliverStep1Open)!);
    expect(JSON.parse(screen.getByTestId("submit-form").textContent!)).toMatchObject({ communityId: 1, typeId: 3 });
    const choice = screen.getByLabelText(t.actions.deliverChoose) as HTMLSelectElement;
    expect([...choice.options].map((o) => o.textContent)).toEqual([
      t.actions.engagementOption("14", t.actions.engagementStatuses.PENDING),
      t.actions.engagementOption("12", t.actions.engagementStatuses.REJECTED),
    ]);
    await userEvent.click(button(t.actions.deliver)!);
    expect(net.execute).toHaveBeenCalledWith("deliver", [4n, 14n], expect.anything());
    expect(button(t.actions.giveBack)).toBeEnabled();
  });

  it("without submitted work there is nothing to deliver yet", () => {
    show("TAKEN", WORKER);
    expect(screen.getByText(t.actions.deliverNone)).toBeInTheDocument();
    expect(button(t.actions.deliver)).toBeNull();
  });

  it("links the delivered engagement, and anyone starts the review when the decision is final", async () => {
    show("DELIVERED", OTHER, { facts: { jury: { phase: "final", approved: false } } });
    expect(screen.getByRole("link", { name: /12/ })).toHaveAttribute("href", expect.stringContaining("12"));
    expect(screen.getByText(t.actions.startReviewRejected)).toBeInTheDocument();
    await userEvent.click(button(t.actions.startReview)!);
    expect(net.execute).toHaveBeenCalledWith("startReview", [4n], expect.anything());
  });

  it("the funder accepts, or objects with evidence and pays the fee the contract quotes", async () => {
    show("REVIEW", FUNDER);
    expect(next()).toContain(t.detail.until(when(NOW + DAY)));
    expect(next()).toContain(t.steps.settlePay);
    const form = screen.getByRole("form", { name: t.actions.object });
    expect(form.textContent).toContain(t.actions.feePayer);
    expect(form.textContent).toContain(t.actions.fee("0.002 ETH"));
    expect(form.textContent).toContain(t.actions.silentApproved);
    await userEvent.click(within(form).getByRole("button", { name: t.actions.object }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(t.actions.evidenceRequired);
    await userEvent.type(within(form).getByLabelText(t.actions.evidence), "The paint is not dry");
    await userEvent.click(within(form).getByRole("button", { name: t.actions.object }));
    await waitFor(() =>
      expect(net.execute).toHaveBeenCalledWith("object", [4n, "ipfs://uploaded", 0n], expect.objectContaining({ valueFrom: "arbitrationCost", valueFromArgs: [4n] }))
    );
    await userEvent.click(button(t.actions.accept)!);
    expect(net.execute).toHaveBeenCalledWith("accept", [4n, 0n], expect.anything());
  });

  it("sends nothing when the evidence could not be stored", async () => {
    server.use(http.post("*/api/ipfs/upload", () => HttpResponse.json({ error: "no storage" }, { status: 500 })));
    show("REVIEW", FUNDER);
    const form = screen.getByRole("form", { name: t.actions.object });
    await userEvent.type(within(form).getByLabelText(t.actions.evidence), "text");
    await userEvent.click(within(form).getByRole("button", { name: t.actions.object }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(t.actions.uploadFailed("no storage"));
    expect(net.execute).not.toHaveBeenCalled();
  });

  it("a position with permission manages a treasury offer, and acts with that position", async () => {
    show("REVIEW", OTHER, { offer: { fromTreasury: true, funder: SAFE }, viewer: { permits: { accept: 9n } } });
    expect(screen.getByTestId("offer-terms").textContent).toContain(t.treasury);
    expect(next()).toContain(t.who.treasuryManager);
    expect(screen.getByText(t.detail.withPosition("9"))).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: t.actions.object })).toBeNull();
    await userEvent.click(button(t.actions.accept)!);
    expect(net.execute).toHaveBeenCalledWith("accept", [4n, 9n], expect.anything());
  });

  it("says when the permission could not be checked", () => {
    show("REVIEW", OTHER, { offer: { fromTreasury: true, funder: SAFE }, state: { permitsUnknown: true } });
    expect(screen.getByText(t.detail.permitsUnknown)).toBeInTheDocument();
  });

  it("the worker takes a final rejection to the arbitrator, knowing they get the money without an SBT", async () => {
    show("REJECTED", WORKER);
    const form = screen.getByRole("form", { name: t.actions.disputeRejection });
    expect(form.textContent).toContain(t.actions.disputeRejectionHelp);
    expect(form.textContent).toContain(t.actions.feePayer);
    expect(form.textContent).toContain(t.actions.silentRejected);
    await userEvent.type(within(form).getByLabelText(t.actions.evidence), "https://example.org/proof");
    await userEvent.click(within(form).getByRole("button", { name: t.actions.disputeRejection }));
    await waitFor(() =>
      expect(net.execute).toHaveBeenCalledWith("disputeRejection", [4n, "https://example.org/proof"], expect.objectContaining({ valueFrom: "arbitrationCost" }))
    );
  });

  it("during a dispute both sides add evidence, and the limit comes from the contract", async () => {
    show("DISPUTED", WORKER, { facts: { arbitrationTimeout: 45 * DAY } });
    expect(next()).toContain(t.detail.until(when(NOW + 44 * DAY)));
    expect(next()).toContain(t.steps.settleSilent);
    const form = screen.getByRole("form", { name: t.actions.submitEvidence });
    await userEvent.type(within(form).getByLabelText(t.actions.evidence), "ipfs://proof");
    await userEvent.click(within(form).getByRole("button", { name: t.actions.submitEvidence }));
    await waitFor(() => expect(net.execute).toHaveBeenCalledWith("submitEvidence", [4n, "ipfs://proof", 0n], expect.anything()));
  });

  it("anyone settles a ruling and reopens a missed task", async () => {
    const { unmount } = show("RULED_WORKER", OTHER);
    await userEvent.click(button(t.actions.settle)!);
    expect(net.execute).toHaveBeenCalledWith("settle", [4n], expect.anything());
    unmount();
    show("TAKEN", OTHER, { offer: { deadline: NOW - 1 } });
    await userEvent.click(button(t.actions.reopen)!);
    expect(net.execute).toHaveBeenCalledWith("reopen", [4n], expect.anything());
  });

  it("explains a refused call in plain words, and a refused signature is not a failure", async () => {
    const { BaseError, ContractFunctionRevertedError, encodeErrorResult } = await import("viem");
    const { WORK_OFFERS_ABI } = await import("../../../lib/work-offers/calls");
    const cause = new ContractFunctionRevertedError({ abi: WORK_OFFERS_ABI, data: encodeErrorResult({ abi: WORK_OFFERS_ABI, errorName: "HoldsTask", args: [2n] } as never), functionName: "take" });
    net.execute = vi.fn().mockRejectedValueOnce(new WriteFailedError("raw", { cause: new BaseError("x", { cause }) })).mockRejectedValueOnce(new WriteRejectedError("no"));
    show("OPEN", OTHER);
    await userEvent.click(button(t.actions.take)!);
    expect(await screen.findByRole("alert")).toHaveTextContent(t.errors.HoldsTask);
    await userEvent.click(button(t.actions.take)!);
    expect(await screen.findByText(t.actions.rejected)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells the whole history", () => {
    const row = (over: Partial<WorkOfferEventDto>): WorkOfferEventDto => ({
      id: over.kind!, kind: "", status: "", by: FUNDER, worker: WORKER, deadline: null, engagementId: null, approved: null, disputeId: null, ruling: null, forWorker: null,
      closedHow: null, paidTo: null, amount: null, uri: null, txHash: "0x1", at: "2033-05-18T03:33:20.000Z", ...over,
    });
    net.record.offer = { cannotTakeAgain: [] };
    net.record.history = [
      row({ kind: "closed", closedHow: "RULING", paidTo: WORKER, amount: "250000000" }),
      row({ kind: "ruled", ruling: "0", forWorker: true }),
      row({ kind: "evidence", uri: "https://example.org/e" }),
      row({ kind: "disputed", disputeId: "5" }),
      row({ kind: "review_started", approved: true, deadline: String(NOW) }),
      row({ kind: "delivered", engagementId: "12" }),
      row({ kind: "taken", deadline: String(NOW) }),
      row({ kind: "worker_chosen" }),
      row({ kind: "published" }),
    ];
    show("PAID", OTHER);
    const history = screen.getByRole("region", { name: t.history.title });
    const text = history.textContent!;
    const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
    for (const line of [
      t.history.published(short(FUNDER)),
      t.history.workerChosen(short(FUNDER), short(WORKER)),
      t.history.taken(short(WORKER), when(NOW)),
      t.history.delivered(short(WORKER), "12"),
      t.history.reviewApproved(when(NOW)),
      t.history.disputed(short(FUNDER), "5"),
      t.history.ruledNone(t.history.outcomePay),
      t.history.closed.RULING("250 USDC", short(WORKER)),
    ]) expect(text).toContain(line);
    expect(within(history).getByRole("link", { name: t.history.evidence })).toHaveAttribute("href", "https://example.org/e");
    expect(next()).toContain(t.detail.closed);
  });

  it("an offer of a replaced module works in its own contract once the indexer vouches for it", async () => {
    net.module = { address: SAFE, isLoading: false, isError: false };
    net.record.offer = { cannotTakeAgain: [] };
    show("RULED_WORKER", OTHER);
    expect(screen.getByText(t.detail.replacedModule)).toBeInTheDocument();
    await userEvent.click(button(t.actions.settle)!);
    expect(net.surfaces.at(-1)).toMatchObject({ target: MODULE });
  });

  it("a contract that nobody vouches for shows nothing to sign", () => {
    net.module = { address: SAFE, isLoading: false, isError: false };
    net.record.isMissing = true;
    show("OPEN", OTHER);
    expect(screen.getByText(t.detail.notFound)).toBeInTheDocument();
    expect(button(t.actions.take)).toBeNull();
  });

  it("when nothing could be checked it says so instead of saying the offer does not exist", () => {
    net.module = { address: undefined, isLoading: false, isError: true };
    net.record.isError = true;
    show("OPEN", OTHER);
    expect(screen.getByRole("alert")).toHaveTextContent(t.detail.unverified);
    expect(button(t.actions.take)).toBeNull();
  });

  it("if the contract cannot be read it shows the indexer's record, without actions", () => {
    net.stateError = true;
    net.record.offer = {
      moduleAddress: MODULE, offerId: "4", status: "OPEN", funder: FUNDER, fromTreasury: false, actionTypeId: "3", currency: "0x00000000000000000000000000000000000000c1", amount: "250000000",
      deliveryPeriod: "86400", reviewPeriod: "86400", engagementsAddress: SAFE, arbitrator: SAFE, descriptionUri: "ipfs://desc", chosenWorker: null, worker: null, deadline: null,
      engagementsBefore: null, engagementId: null, juryApproved: null, reviewEnds: null, disputedAt: null, cannotTakeAgain: [],
    };
    mockWagmiHooks({ connected: true, address: OTHER });
    renderWithProviders(<OfferDetail communityId={1} moduleAddress={MODULE} offerId={4n} />);
    expect(screen.getByRole("alert")).toHaveTextContent(t.detail.chainError);
    expect(screen.getByTestId("offer-terms").textContent).toContain("250 USDC");
    expect(button(t.actions.take)).toBeNull();
  });

  it("in Spanish", () => {
    document.cookie = `${LOCALE_COOKIE_KEY}=es`;
    const es = getWorkOffersI18n("es");
    show("REVIEW", FUNDER);
    expect(next()).toContain(`${es.who.funder} ${es.steps.acceptOrObject}`);
    expect(button(es.actions.accept)).toBeEnabled();
    expect(screen.getByRole("form", { name: es.actions.object }).textContent).toContain("Quien va al árbitro paga su tarifa");
  });
});

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zeroAddress } from "viem";

import { LOCALE_COOKIE_KEY } from "../../../lib/i18n";
import { getWorkOffersI18n } from "../../../lib/i18n-work-offers";
import { getTreasurySpendI18n } from "../../../lib/i18n-treasury-spend";
import { server } from "../server";
import { mockWagmiHooks, renderWithProviders } from "../utils";
import { DAY, FUNDER, MODULE, OTHER, USDC } from "./helpers";

const net = vi.hoisted(() => ({
  module: { address: undefined as string | undefined, isLoading: false, isError: false },
  context: undefined as unknown,
  contextError: false,
  isMember: true as boolean | null,
  allowance: 0n,
  uploads: 0,
  calls: [] as unknown[][],
  execute: undefined as unknown as (...args: unknown[]) => Promise<unknown>,
  treasury: "ready" as "ready" | "notGoverned" | "unavailable",
  prepare: undefined as unknown as (...args: unknown[]) => Promise<unknown>,
}));
vi.mock("../../../hooks/useWorkOffers", async (original) => ({ ...(await original<object>()), useWorkOffersModule: () => net.module }));
vi.mock("../../../hooks/usePublishOffer", () => ({
  usePublishContext: () => ({ context: net.context, isLoading: false, isError: net.contextError, isMember: net.isMember, refetch: () => undefined }),
  useReadAllowance: () => async () => net.allowance,
  usePrepareTreasuryOffer: () => (net.treasury === "ready" ? { status: "ready", prepare: net.prepare } : { status: net.treasury }),
}));
vi.mock("../../../hooks/useValuableActionCatalog", () => ({
  useValuableActionCatalog: () => ({ items: [{ actionId: 3, title: "Paint", isActive: true }, { actionId: 4, title: "Old", isActive: false }], isLoading: false, isError: false }),
}));
vi.mock("../../../hooks/useWriteSurface", () => ({
  useWriteSurface: (input: { target?: string; functionName: string }) => ({
    surface: { kind: "direct" },
    execute: (...args: unknown[]) => {
      net.calls.push([input.target, input.functionName, args[0]]);
      return net.execute(input.functionName, ...args);
    },
  }),
}));

import { PublishOfferForm } from "../../../components/work-offers/publish-offer-form";

const t = getWorkOffersI18n("en").publish;
const currency = { address: USDC, decimals: 6, symbol: "USDC", balance: 300_000_000n, treasuryBalance: 900_000_000n, limitsActive: true };

async function fill(texts: { amount?: string; worker?: string } = {}) {
  await userEvent.selectOptions(screen.getByLabelText(t.action), "3");
  await userEvent.type(screen.getByLabelText(t.amount), texts.amount ?? "250");
  await userEvent.clear(screen.getByLabelText(t.deliveryDays));
  await userEvent.type(screen.getByLabelText(t.deliveryDays), "7");
  if (texts.worker) await userEvent.type(screen.getByLabelText(t.worker), texts.worker);
  await userEvent.type(screen.getByLabelText(t.taskTitle), "Paint the hall");
  await userEvent.type(screen.getByLabelText(t.description), "Two coats");
}

beforeEach(() => {
  mockWagmiHooks({ connected: true, address: FUNDER });
  Object.assign(net, {
    module: { address: MODULE, isLoading: false, isError: false },
    context: { hasArbitrator: true, paused: false, currencies: [currency] },
    contextError: false, isMember: true, allowance: 0n, uploads: 0, calls: [], treasury: "ready",
    execute: vi.fn(async () => ({ txHash: "0xabc", receipt: { logs: [] } })),
    prepare: vi.fn(async () => ({ ok: true, actions: [] })),
  });
  server.use(http.post("*/api/ipfs/upload", () => { net.uploads++; return HttpResponse.json({ cid: "d" }); }));
  window.sessionStorage.clear();
});
afterEach(() => {
  document.cookie = `${LOCALE_COOKIE_KEY}=; max-age=0`;
});

describe("PublishOfferForm", () => {
  it("without an arbitrator it says so and there is no form to fill", () => {
    net.context = { hasArbitrator: false, paused: false, currencies: [currency] };
    renderWithProviders(<PublishOfferForm communityId={1} />);
    expect(screen.getByRole("alert")).toHaveTextContent(t.noArbitrator);
    expect(screen.queryByRole("form")).toBeNull();
  });

  it.each([
    ["paused", { context: { hasArbitrator: true, paused: true, currencies: [currency] } }, t.paused],
    ["no currency allowed", { context: { hasArbitrator: true, paused: false, currencies: [] } }, t.noCurrencies],
    ["contract not read", { context: undefined, contextError: true }, t.stateError],
  ])("%s: no form", (_name, over, text) => {
    Object.assign(net, over);
    renderWithProviders(<PublishOfferForm communityId={1} />);
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("a member approves exactly the amount and then publishes", async () => {
    renderWithProviders(<PublishOfferForm communityId={1} />);
    expect(screen.queryByRole("option", { name: "Old" })).toBeNull();
    await fill();
    await userEvent.click(screen.getByRole("button", { name: t.submitMember }));
    expect(await screen.findByText(t.published)).toBeInTheDocument();
    expect(net.calls).toEqual([
      [USDC, "approve", [MODULE, 250_000_000n]],
      [MODULE, "publish", [3n, USDC, 250_000_000n, 7 * DAY, zeroAddress, "ipfs://d"]],
    ]);
  });

  it("skips the approval when the module already has it, and reserves the offer for one person", async () => {
    net.allowance = 250_000_000n;
    renderWithProviders(<PublishOfferForm communityId={1} />);
    await fill({ worker: OTHER });
    await userEvent.click(screen.getByRole("button", { name: t.submitMember }));
    await waitFor(() => expect(net.calls).toEqual([[MODULE, "publish", [3n, USDC, 250_000_000n, 7 * DAY, OTHER, "ipfs://d"]]]));
  });

  it("does not store the description again when the person retries", async () => {
    net.execute = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue({ txHash: "0xabc", receipt: { logs: [] } });
    renderWithProviders(<PublishOfferForm communityId={1} />);
    await fill();
    await userEvent.click(screen.getByRole("button", { name: t.submitMember }));
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
    await userEvent.click(screen.getByRole("button", { name: t.submitMember }));
    expect(await screen.findByText(t.published)).toBeInTheDocument();
    expect(net.uploads).toBe(1);
  });

  it("checks the fields before asking for any signature", async () => {
    renderWithProviders(<PublishOfferForm communityId={1} />);
    await fill({ amount: "301", worker: FUNDER });
    await userEvent.clear(screen.getByLabelText(t.deliveryDays));
    await userEvent.type(screen.getByLabelText(t.deliveryDays), "366");
    await userEvent.click(screen.getByRole("button", { name: t.submitMember }));
    const errors = screen.getAllByRole("alert").map((e) => e.textContent);
    expect(errors).toContain(t.amountBalance);
    expect(errors).toContain(getWorkOffersI18n("en").errors.InvalidDeliveryPeriod);
    expect(errors).toContain(getWorkOffersI18n("en").errors.OwnOffer);
    expect(net.calls).toEqual([]);
    expect(net.uploads).toBe(0);
  });

  it("someone who is not a member can only prepare a treasury proposal", () => {
    net.isMember = false;
    renderWithProviders(<PublishOfferForm communityId={1} />);
    expect(screen.getByLabelText(t.me)).toBeDisabled();
    expect(screen.getByLabelText(t.treasury)).toBeChecked();
    expect(screen.getByText(t.notMember)).toBeInTheDocument();
  });

  it("warns that the treasury's limit is used twice, and prepares the proposal", async () => {
    renderWithProviders(<PublishOfferForm communityId={1} />);
    await userEvent.click(screen.getByLabelText(t.treasury));
    expect(screen.getByText(t.limitDoubleNoAmount)).toBeInTheDocument();
    await fill();
    expect(screen.getByText(t.limitDouble("250 USDC", "500 USDC"))).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: t.submitTreasury }));
    expect(await screen.findByText(t.draftReady)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t.openComposer })).toHaveAttribute("href", "/communities/1/governance/proposals/new?template=treasury_spend");
    expect(net.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ moduleAddress: MODULE, terms: { actionTypeId: 3n, currency: USDC, amount: 250_000_000n, deliveryDays: 7, chosenWorker: null } })
    );
    expect(net.calls).toEqual([]);
  });

  it("without limits it says nothing about them, and if they were not read it says that", async () => {
    net.context = { hasArbitrator: true, paused: false, currencies: [{ ...currency, limitsActive: false }] };
    const { unmount } = renderWithProviders(<PublishOfferForm communityId={1} />);
    await userEvent.click(screen.getByLabelText(t.treasury));
    expect(screen.queryByText(t.limitDoubleNoAmount)).toBeNull();
    unmount();
    net.context = { hasArbitrator: true, paused: false, currencies: [{ ...currency, limitsActive: null }] };
    renderWithProviders(<PublishOfferForm communityId={1} />);
    await userEvent.click(screen.getByLabelText(t.treasury));
    expect(screen.getByText(t.limitUnknown)).toBeInTheDocument();
  });

  it.each(["WINDOW_EXCEEDED", "INSUFFICIENT_BALANCE"] as const)("explains which treasury rule stops the proposal: %s", async (code) => {
    net.prepare = vi.fn(async () => ({ ok: false, code }));
    renderWithProviders(<PublishOfferForm communityId={1} />);
    await userEvent.click(screen.getByLabelText(t.treasury));
    await fill();
    await userEvent.click(screen.getByRole("button", { name: t.submitTreasury }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t.blocked(getTreasurySpendI18n("en").builder.reasons[code]));
    expect(screen.queryByRole("link", { name: t.openComposer })).toBeNull();
  });

  it.each(["en", "es"] as const)("while a wallet controls the treasury it says what to do instead and prepares nothing (%s)", async (locale) => {
    document.cookie = `${LOCALE_COOKIE_KEY}=${locale}`;
    net.treasury = "notGoverned";
    const text = getWorkOffersI18n(locale).publish;
    renderWithProviders(<PublishOfferForm communityId={1} />);
    expect(screen.queryByText(text.treasuryNotGoverned)).toBeNull();
    await userEvent.click(screen.getByLabelText(text.treasury));
    expect(screen.getByRole("alert")).toHaveTextContent(text.treasuryNotGoverned);
    expect(screen.getByRole("button", { name: text.submitTreasury })).toBeDisabled();
    await userEvent.click(screen.getByLabelText(text.me));
    expect(screen.getByRole("button", { name: text.submitMember })).toBeEnabled();
  });

  it("in Spanish", async () => {
    document.cookie = `${LOCALE_COOKIE_KEY}=es`;
    const es = getWorkOffersI18n("es").publish;
    renderWithProviders(<PublishOfferForm communityId={1} />);
    await userEvent.click(screen.getByLabelText(es.treasury));
    expect(screen.getByText(es.limitDoubleNoAmount)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: es.submitTreasury })).toBeEnabled();
  });
});

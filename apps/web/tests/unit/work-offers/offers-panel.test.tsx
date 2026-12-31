import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOCALE_COOKIE_KEY } from "../../../lib/i18n";
import { getWorkOffersI18n } from "../../../lib/i18n-work-offers";
import { formatTimestamp } from "../../../lib/treasury/format";
import type { WorkOfferDto } from "../../../lib/work-offers/offer";
import { mockWagmiHooks, renderWithProviders } from "../utils";
import { FUNDER, MODULE, NOW, OTHER, SAFE, USDC, WORKER } from "./helpers";

const net = vi.hoisted(() => ({
  filters: [] as unknown[],
  list: { offers: [] as unknown, hasMore: false, isLoading: false, isError: false },
  module: { address: "0x1" as string | undefined, isLoading: false, isError: false },
  task: { tasks: [] as unknown[], connected: true, isLoading: false, isError: false },
}));
vi.mock("../../../hooks/useWorkOffers", async (original) => ({
  ...(await original<object>()),
  useWorkOffersModule: () => net.module,
  useWorkOfferList: (_c: number, filters: unknown) => {
    net.filters.push(filters);
    return { ...net.list, refetch: () => undefined };
  },
  useMyTask: () => net.task,
  useCurrencies: () => ({ [USDC]: { decimals: 6, symbol: "USDC" } }),
}));
vi.mock("../../../hooks/useValuableActionCatalog", () => ({ useValuableActionCatalog: () => ({ items: [{ actionId: 3, title: "Paint", isActive: true }], isLoading: false, isError: false }) }));

import { OffersPanel } from "../../../components/work-offers/offers-panel";

const t = getWorkOffersI18n("en");
const dto = (over: Partial<WorkOfferDto> = {}) => ({
  id: `${MODULE}:4`, communityId: 1, moduleAddress: MODULE, offerId: "4", status: "OPEN", funder: FUNDER, fromTreasury: false, actionTypeId: "3", currency: USDC, amount: "250000000",
  deliveryPeriod: "604800", reviewPeriod: "86400", engagementsAddress: SAFE, arbitrator: SAFE, descriptionUri: "ipfs://d", chosenWorker: null, worker: null, deadline: null,
  engagementsBefore: null, engagementId: null, juryApproved: null, reviewEnds: null, disputedAt: null, closedHow: null, paidTo: null, cannotTakeAgain: [], publishedAt: "2026-01-01T00:00:00.000Z", ...over,
});
const last = () => net.filters.at(-1);

beforeEach(() => {
  mockWagmiHooks({ connected: true, address: OTHER });
  net.filters = [];
  net.list = { offers: [dto(), dto({ offerId: "5", fromTreasury: true, funder: SAFE, status: "TAKEN", worker: WORKER, deadline: String(NOW) })], hasMore: true, isLoading: false, isError: false };
  net.module = { address: MODULE, isLoading: false, isError: false };
  net.task = { tasks: [], connected: true, isLoading: false, isError: false };
});
afterEach(() => {
  document.cookie = `${LOCALE_COOKIE_KEY}=; max-age=0`;
});

describe("OffersPanel", () => {
  it("lists the offers with what each one needs, and links to them", () => {
    renderWithProviders(<OffersPanel communityId={1} />);
    const rows = within(screen.getByRole("list", { name: t.title })).getAllByRole("listitem");
    expect(rows[0].textContent).toContain("250 USDC");
    expect(rows[0].textContent).toContain("Paint");
    expect(rows[0].textContent).toContain(t.statuses.OPEN);
    expect(rows[1].textContent).toContain(t.treasury);
    expect(rows[1].textContent).toContain(formatTimestamp(NOW, "en"));
    expect(screen.getByRole("link", { name: t.list.open("4") })).toHaveAttribute("href", `/communities/1/coordination/work-offers/${MODULE}/4`);
    expect(screen.getByRole("link", { name: t.list.publish })).toHaveAttribute("href", "/communities/1/coordination/work-offers/new");
  });

  it("filters by status and by what is mine, and goes through the pages", async () => {
    renderWithProviders(<OffersPanel communityId={1} />);
    expect(last()).toMatchObject({ offset: 0, status: undefined, funder: undefined, worker: undefined });
    await userEvent.click(screen.getByRole("button", { name: t.list.next }));
    expect(last()).toMatchObject({ offset: 20 });
    await userEvent.selectOptions(screen.getByLabelText(t.list.status), "OPEN");
    expect(last()).toMatchObject({ offset: 0, status: "OPEN" });
    await userEvent.selectOptions(screen.getByLabelText(t.list.show), "funded");
    expect(last()).toMatchObject({ funder: OTHER, worker: undefined });
    await userEvent.selectOptions(screen.getByLabelText(t.list.show), "working");
    expect(last()).toMatchObject({ funder: undefined, worker: OTHER });
  });

  it("shows my task and until when", () => {
    net.task.tasks = [{ moduleAddress: MODULE, offerId: 4n, deadline: NOW + 10, now: NOW }, { moduleAddress: SAFE, offerId: 2n, deadline: NOW - 10, now: NOW }];
    renderWithProviders(<OffersPanel communityId={1} />);
    const mine = screen.getByRole("region", { name: t.myTask.title });
    expect(mine.textContent).toContain(t.myTask.deliverBy(formatTimestamp(NOW + 10, "en")));
    expect(mine.textContent).toContain(t.myTask.late(formatTimestamp(NOW - 10, "en")));
    expect(within(mine).getAllByRole("link")[0]).toHaveAttribute("href", `/communities/1/coordination/work-offers/${MODULE}/4`);
  });

  it("empty, loading, failed and missing are different things", () => {
    net.list = { offers: [], hasMore: false, isLoading: false, isError: false };
    const { unmount } = renderWithProviders(<OffersPanel communityId={1} />);
    expect(screen.getByText(t.list.empty)).toBeInTheDocument();
    expect(screen.getByText(t.myTask.none)).toBeInTheDocument();
    unmount();
    net.list = { offers: null, hasMore: false, isLoading: false, isError: true };
    net.task = { tasks: [], connected: true, isLoading: false, isError: true };
    const second = renderWithProviders(<OffersPanel communityId={1} />);
    expect(screen.getByText(t.indexerError)).toBeInTheDocument();
    expect(screen.getByText(t.myTask.error)).toBeInTheDocument();
    second.unmount();
    net.module = { address: undefined, isLoading: false, isError: false };
    net.list = { offers: [], hasMore: false, isLoading: false, isError: false };
    const third = renderWithProviders(<OffersPanel communityId={1} />);
    expect(screen.getByText(t.moduleMissing)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: t.list.publish })).toBeNull();
    third.unmount();
    net.module = { address: undefined, isLoading: false, isError: true };
    renderWithProviders(<OffersPanel communityId={1} />);
    expect(screen.getByText(t.moduleError)).toBeInTheDocument();
    expect(screen.queryByText(t.moduleMissing)).toBeNull();
  });

  it("in Spanish", () => {
    document.cookie = `${LOCALE_COOKIE_KEY}=es`;
    const es = getWorkOffersI18n("es");
    renderWithProviders(<OffersPanel communityId={1} />);
    expect(screen.getByRole("link", { name: es.list.publish })).toBeInTheDocument();
    expect(screen.getByLabelText(es.list.status)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: es.myTask.title })).toBeInTheDocument();
  });
});

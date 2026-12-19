import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SBT = "0x00000000000000000000000000000000000000b7";
const ONE = "0x00000000000000000000000000000000000000a1";
const GONE = "0x00000000000000000000000000000000000000a2";

type Form = { functionName: string; targetId?: string; target?: string; unrestricted?: boolean; mapError?: (e: unknown) => string; fields: Array<{ name: string; options?: Array<{ value: string }> }>; buildArgs: (v: Record<string, unknown>) => unknown[] };
const state = vi.hoisted(() => ({ forms: [] as Form[], query: {} as Record<string, unknown>, failures: {} as Record<string, unknown>, chain: {} as Record<string, unknown>, sbt: undefined as string | undefined, modulesError: false }));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useReadContract: () => ({ refetch: vi.fn(), isLoading: false, isError: false, data: undefined, ...state.chain }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => (state.modulesError ? { modules: null, isError: true } : { modules: { valuableActionSBT: state.sbt, accessManager: "0xam" }, isError: false }) }));
vi.mock("../../../hooks/useAddons", () => ({ 
  useAddons: () => ({ refetch: vi.fn(), isLoading: false, isError: false, data: null, ...state.query }),
  useAddonFailures: () => ({ refetch: vi.fn(), isLoading: false, isError: false, data: null, ...state.failures }),
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: Form) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { AddonsPanel } from "../../../components/settings/addons-panel";
import { getAddonsI18n } from "../../../lib/i18n-addons";
import { refusal } from "../../support/sbt-refusal";

const t = getAddonsI18n();
const addon = (address: string, active: boolean, failedCalls = 0) => ({
  id: `1:${address}`, communityId: 1, addon: address, active, failedCalls, updatedAt: "2026-12-18T00:00:00.000Z",
});

beforeEach(() => {
  state.forms = [];
  state.sbt = SBT;
  state.modulesError = false;
  state.chain = { data: [ONE] };
  state.query = { data: { communityId: 1, items: [addon(ONE, true, 2), addon(GONE, false)] } };
  state.failures = {
    data: {
      communityId: 1,
      items: [
        { id: "0xb:2", addon: GONE, tokenId: "9", notice: "ended", failedAt: "2026-12-18T00:00:00.000Z" },
        { id: "0xa:1", addon: ONE, tokenId: "7", notice: "issued", failedAt: "2026-12-17T00:00:00.000Z" },
      ],
    },
  };
});

describe("AddonsPanel (SHI-329)", () => {
  it("lists active add-ons only, with their failed notices", () => {
    render(<AddonsPanel communityId={1} />);
    const row = screen.getByTestId(`addon-${ONE}`);
    expect(row.textContent).toContain(`${t.failedCalls}: 2`);
    expect(screen.queryByTestId(`addon-${GONE}`)).toBeNull();
  });

  it("lists each failed notice with its SBT and kind, those of removed add-ons included", () => {
    render(<AddonsPanel communityId={1} />);
    const issued = screen.getByTestId("addon-failure-0xa:1").textContent;
    expect(issued).toContain(ONE);
    expect(issued).toContain("#7");
    expect(issued).toContain(t.issued);
    const ended = screen.getByTestId("addon-failure-0xb:2").textContent;
    expect(ended).toContain(GONE);
    expect(ended).toContain("#9");
    expect(ended).toContain(t.ended);
  });

  it("tells the admin why the contract refused", () => {
    render(<AddonsPanel communityId={1} />);
    for (const form of state.forms) expect(form.mapError!(refusal("Too many add-ons"))).toBe(t.errors.tooMany);
  });

  it("adds any address and removes one of the active add-ons, through the restricted SBT calls", () => {
    render(<AddonsPanel communityId={1} />);
    const add = state.forms.find((f) => f.functionName === "addAddon")!;
    const remove = state.forms.find((f) => f.functionName === "removeAddon")!;
    for (const form of [add, remove]) {
      expect(form).toMatchObject({ targetId: "valuableActionSBT", target: SBT });
      expect(form.unrestricted).toBeUndefined();
      expect(form.buildArgs({ addon: ONE })).toEqual([ONE]);
    }
    expect(remove.fields[0]!.options!.map((o) => o.value)).toEqual([ONE]);
  });

  it("lists and removes what the contract says while the indexer is down", () => {
    state.query = { isError: true };
    state.failures = { isError: true };
    render(<AddonsPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.historyError);
    expect(screen.getByTestId(`addon-${ONE}`)).toBeInTheDocument();
    expect(screen.getByTestId("form-removeAddon")).toBeInTheDocument();
  });

  it("says so when the community's contracts cannot be read, instead of loading forever", () => {
    state.modulesError = true;
    render(<AddonsPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.readError);
    expect(screen.queryByText(t.loading)).toBeNull();
  });

  it("shows no remove form without add-ons, and says when the list cannot be read", () => {
    state.chain = { data: [] };
    const { unmount } = render(<AddonsPanel communityId={1} />);
    expect(screen.getByText(t.empty)).toBeInTheDocument();
    expect(screen.queryByTestId("form-removeAddon")).toBeNull();
    unmount();
    state.chain = { isError: true };
    render(<AddonsPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.readError);
    expect(screen.queryByText(t.empty)).toBeNull();
  });
});

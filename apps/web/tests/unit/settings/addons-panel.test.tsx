import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SBT = "0x00000000000000000000000000000000000000b7";
const ONE = "0x00000000000000000000000000000000000000a1";
const GONE = "0x00000000000000000000000000000000000000a2";

type Form = { functionName: string; targetId?: string; target?: string; unrestricted?: boolean; fields: Array<{ name: string; options?: Array<{ value: string }> }>; buildArgs: (v: Record<string, unknown>) => unknown[] };
const state = vi.hoisted(() => ({ forms: [] as Form[], query: {} as Record<string, unknown>, chain: {} as Record<string, unknown>, sbt: undefined as string | undefined }));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useReadContract: () => ({ refetch: vi.fn(), isLoading: false, isError: false, data: undefined, ...state.chain }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { valuableActionSBT: state.sbt, accessManager: "0xam" } }) }));
vi.mock("../../../hooks/useAddons", () => ({ useAddons: () => ({ refetch: vi.fn(), isLoading: false, isError: false, data: null, ...state.query }) }));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: Form) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { AddonsPanel } from "../../../components/settings/addons-panel";
import { getAddonsI18n } from "../../../lib/i18n-addons";

const t = getAddonsI18n();
const addon = (address: string, active: boolean, failedCalls = 0) => ({
  id: `1:${address}`, communityId: 1, addon: address, active, failedCalls,
  lastFailedTokenId: failedCalls ? "9" : null, lastFailedNotice: null, lastFailedAt: failedCalls ? "2026-12-18T00:00:00.000Z" : null, updatedAt: "2026-12-18T00:00:00.000Z",
});

beforeEach(() => {
  state.forms = [];
  state.sbt = SBT;
  state.chain = { data: [ONE] };
  state.query = { data: { communityId: 1, items: [addon(ONE, true, 2), addon(GONE, false)] } };
});

describe("AddonsPanel (SHI-329)", () => {
  it("lists active add-ons only, with their failed notices", () => {
    render(<AddonsPanel communityId={1} />);
    const row = screen.getByTestId(`addon-${ONE}`);
    expect(row.textContent).toContain(`${t.failedCalls}: 2`);
    expect(row.textContent).toContain("#9");
    expect(screen.queryByTestId(`addon-${GONE}`)).toBeNull();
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
    render(<AddonsPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.historyError);
    expect(screen.getByTestId(`addon-${ONE}`)).toBeInTheDocument();
    expect(screen.getByTestId("form-removeAddon")).toBeInTheDocument();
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

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const ME = A(0xa1);
const OTHER = A(0xb2);
const AM = A(1);

const h = vi.hoisted(() => ({ loadPendingOperations: vi.fn(), lookupOperation: vi.fn(), sendSimulatedCall: vi.fn() }));
const dctx = vi.hoisted(() => ({ am: "0x0000000000000000000000000000000000000001", client: { readContract: vi.fn() } }));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: "0x00000000000000000000000000000000000000a1" }),
  usePublicClient: () => dctx.client,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { accessManager: dctx.am } }),
}));
vi.mock("../../../lib/access-delay/operations", async (orig) => ({ ...(await orig<object>()), loadPendingOperations: h.loadPendingOperations, lookupOperation: h.lookupOperation }));
vi.mock("../../../lib/governance-handoff/chain", () => ({ sendSimulatedCall: h.sendSimulatedCall }));

import { ChainEventsError } from "../../../lib/deploy/recent-logs";
import { DelayedOperationsPanel } from "../../../components/access-delay/delayed-operations-panel";

const nowSec = () => BigInt(Math.floor(Date.now() / 1000));
const op = (caller: `0x${string}`, schedule: bigint, data = "0x01") => ({ operationId: `0xid${data}` as `0x${string}`, caller, target: A(9), data: data as `0x${string}`, schedule });

describe("DelayedOperationsPanel", () => {
  beforeEach(() => {
    h.loadPendingOperations.mockReset();
    h.sendSimulatedCall.mockReset();
    h.lookupOperation.mockReset();
    h.sendSimulatedCall.mockResolvedValue("0xhash");
    dctx.am = "0x0000000000000000000000000000000000000001";
    dctx.client.readContract.mockReset();
  });

  it("disables Execute and Cancel after a failed load (no verified context)", async () => {
    h.loadPendingOperations.mockRejectedValue(new Error("logs unavailable"));
    render(<DelayedOperationsPanel communityId={1} />);
    await screen.findByText(/logs unavailable/);
    expect(screen.queryByRole("button", { name: /Ejecutar|Execute/ })).toBeNull();
  });

  it("names the variable of a better node when the events cannot be read, and does not say there are none", async () => {
    const readError = new ChainEventsError(Object.assign(new Error("HTTP request failed"), { details: '{"code":-32614,"message":"eth_getLogs is limited to a 200 range"}' }));
    h.loadPendingOperations.mockResolvedValue({ operations: [], truncated: true, expiration: 604_800n, readError });
    h.lookupOperation.mockRejectedValue(readError);
    render(<DelayedOperationsPanel communityId={1} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/NEXT_PUBLIC_RPC_BASE_SEPOLIA.*limited to a 200 range$/);
    expect(screen.queryByText(/No hay operaciones pendientes|no pending operations/)).toBeNull();
  });

  it("discards a late load from the previous AccessManager", async () => {
    let resolveOld!: (v: unknown) => void;
    h.loadPendingOperations.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
    h.loadPendingOperations.mockResolvedValue({ operations: [], truncated: false, expiration: 604_800n });
    const { rerender } = render(<DelayedOperationsPanel communityId={1} />);
    dctx.am = "0x0000000000000000000000000000000000000002";
    rerender(<DelayedOperationsPanel communityId={2} />);
    await screen.findByText(/No hay operaciones pendientes|no pending operations/);
    resolveOld({ operations: [op(ME, nowSec() - 10n)], truncated: false, expiration: 604_800n });
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId("delayed-operation")).toBeNull();
  });

  it("discards a manual lookup that resolves after the context changed", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [], truncated: false, expiration: 604_800n });
    let release!: (v: unknown) => void;
    h.lookupOperation.mockImplementation(() => new Promise((r) => (release = r)));
    const { rerender } = render(<DelayedOperationsPanel communityId={1} />);
    await screen.findByText(/No hay operaciones pendientes|no pending operations/);
    const inputs = screen.getAllByPlaceholderText("0x…");
    fireEvent.change(inputs[inputs.length - 2], { target: { value: A(9) } });
    fireEvent.change(inputs[inputs.length - 1], { target: { value: "0x01" } });
    fireEvent.click(screen.getByRole("button", { name: /^Buscar$|^Look up$/ }));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    dctx.am = "0x0000000000000000000000000000000000000002";
    rerender(<DelayedOperationsPanel communityId={2} />);
    release({ operation: op(ME, nowSec() - 10n), expiration: 604_800n, truncated: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId("delayed-operation")).toBeNull();
  });

  it("shows an expired, uncanceled operation found by manual lookup with Cancel enabled", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [], truncated: false, expiration: 604_800n });
    h.lookupOperation.mockResolvedValue({ operation: op(ME, nowSec() - 700_000n), expiration: 604_800n, truncated: false });
    render(<DelayedOperationsPanel communityId={1} />);
    await screen.findByText(/No hay operaciones pendientes|no pending operations/);
    const inputs = screen.getAllByPlaceholderText("0x…");
    fireEvent.change(inputs[inputs.length - 2], { target: { value: A(9) } });
    fireEvent.change(inputs[inputs.length - 1], { target: { value: "0x01" } });
    fireEvent.click(screen.getByRole("button", { name: /^Buscar$|^Look up$/ }));
    const row = await screen.findByTestId("delayed-operation");
    expect(row.getAttribute("data-status")).toBe("expired");
    expect(screen.getByRole("button", { name: /Cancelar|Cancel/ })).toBeEnabled();
  });

  it("a rejected signature shows a neutral message, not 'simulation failed'", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [op(ME, nowSec() - 10n)], truncated: false, expiration: 604_800n });
    h.sendSimulatedCall.mockRejectedValue(Object.assign(new Error("x"), { name: "UserRejectedRequestError", shortMessage: "User rejected the request." }));
    render(<DelayedOperationsPanel communityId={1} />);
    fireEvent.click(await screen.findByRole("button", { name: /Ejecutar|Execute/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Rechazaste la firma|You rejected the signature/);
    expect(alert.textContent).not.toMatch(/simulación|simulation/i);
  });

  it("invalidates the write check after the panel unmounts", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [op(ME, nowSec() - 10n)], truncated: false, expiration: 604_800n });
    const { unmount } = render(<DelayedOperationsPanel communityId={1} />);
    fireEvent.click(await screen.findByRole("button", { name: /Ejecutar|Execute/ }));
    await waitFor(() => expect(h.sendSimulatedCall).toHaveBeenCalled());
    const deps = h.sendSimulatedCall.mock.calls[0][1];
    expect(deps.isCurrent()).toBe(true);
    unmount();
    expect(deps.isCurrent()).toBe(false);
  });

  it("pins the starting chain and a live-context check on every write", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [op(ME, nowSec() - 10n)], truncated: false, expiration: 604_800n });
    render(<DelayedOperationsPanel communityId={1} />);
    fireEvent.click(await screen.findByRole("button", { name: /Ejecutar|Execute/ }));
    await waitFor(() => expect(h.sendSimulatedCall).toHaveBeenCalled());
    const deps = h.sendSimulatedCall.mock.calls[0][1];
    expect(deps.chainId).toBe(84532);
    expect(deps.isCurrent()).toBe(true);
  });

  it("shows a waiting operation with its ETA and a disabled Execute", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [op(ME, nowSec() + 3600n)], truncated: false, expiration: 604_800n });
    render(<DelayedOperationsPanel communityId={1} />);
    const row = await screen.findByTestId("delayed-operation");
    expect(row.getAttribute("data-status")).toBe("waiting");
    expect(screen.getByRole("button", { name: /Ejecutar|Execute/ })).toBeDisabled();
  });

  it("enables Execute when the ETA passed and the wallet is the scheduler, and sends execute(target, data)", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [op(ME, nowSec() - 10n)], truncated: false, expiration: 604_800n });
    render(<DelayedOperationsPanel communityId={1} />);
    const button = await screen.findByRole("button", { name: /Ejecutar|Execute/ });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(h.sendSimulatedCall).toHaveBeenCalledTimes(1));
    expect(h.sendSimulatedCall.mock.calls[0][0]).toMatchObject({ address: AM, functionName: "execute", args: [A(9), "0x01"] });
  });

  it("keeps Execute disabled for an operation scheduled by someone else", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [op(OTHER, nowSec() - 10n)], truncated: false, expiration: 604_800n });
    render(<DelayedOperationsPanel communityId={1} />);
    expect(await screen.findByRole("button", { name: /Ejecutar|Execute/ })).toBeDisabled();
  });

  it("keeps Execute disabled when expired and still offers Cancel(caller, target, data)", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [op(ME, nowSec() - 700_000n)], truncated: false, expiration: 604_800n });
    render(<DelayedOperationsPanel communityId={1} />);
    expect(await screen.findByRole("button", { name: /Ejecutar|Execute/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Cancelar|Cancel/ }));
    await waitFor(() => expect(h.sendSimulatedCall).toHaveBeenCalled());
    expect(h.sendSimulatedCall.mock.calls[0][0]).toMatchObject({ functionName: "cancel", args: [ME, A(9), "0x01"] });
  });

  it("schedules with when=0 (earliest) and refuses invalid input without sending", async () => {
    h.loadPendingOperations.mockResolvedValue({ operations: [], truncated: false, expiration: 604_800n });
    render(<DelayedOperationsPanel communityId={1} />);
    await screen.findByText(/No hay operaciones pendientes|no pending operations/);
    const submit = screen.getAllByRole("button", { name: /^Programar$|^Schedule$/ })[0];
    expect(submit).toBeDisabled();
    const [target, data] = screen.getAllByPlaceholderText("0x…");
    fireEvent.change(target, { target: { value: "bad" } });
    fireEvent.change(data, { target: { value: "0x12" } });
    expect(screen.getByRole("alert").textContent).toMatch(/destino|target/i);
    expect(submit).toBeDisabled();
    fireEvent.change(target, { target: { value: A(9) } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(h.sendSimulatedCall).toHaveBeenCalledTimes(1));
    expect(h.sendSimulatedCall.mock.calls[0][0]).toMatchObject({ functionName: "schedule", args: [A(9), "0x12", 0] });
  });
});

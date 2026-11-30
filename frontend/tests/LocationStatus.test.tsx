import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LocationStatus } from "@/components/arena/LocationStatus";
import { type Fix, useGeolocation } from "@/hooks/useGeolocation";

const fix = (over: Partial<Fix> = {}): Fix => ({ latitude: 28.571, longitude: 77.321, accuracy: 12, timestamp: 100_000, ...over });

function setup(props: Partial<React.ComponentProps<typeof LocationStatus>> = {}) {
  const onToggle = vi.fn();
  const utils = render(
    <QueryClientProvider client={new QueryClient()}>
      <LocationStatus roomId="r1" enabled onToggle={onToggle} status="active" fix={fix()} thresholdM={30} arenaSaved {...props} />
    </QueryClientProvider>,
  );
  return { onToggle, ...utils };
}
const reply = (body: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
afterEach(() => vi.restoreAllMocks());

describe("LocationStatus", () => {
  it("grades accuracy against the server threshold and asks the server where you are", async () => {
    const spy = reply({ state: "INSIDE", reason: null, accuracy_m: 12, accuracy_ok: true, distance_to_boundary_m: 60 });
    setup();
    expect(screen.getByText(/±12 m/)).toHaveTextContent("(good)");
    expect(await screen.findByText("You're inside the playing area.")).toBeInTheDocument();
    expect(spy.mock.calls[0][0]).toBe("/api/v1/rooms/r1/arena/check-position");
    expect(JSON.parse(String(spy.mock.calls[0][1]!.body))).toEqual({ latitude: 28.571, longitude: 77.321, accuracy: 12 });
  });

  it("flags a poor signal and says the position can't be judged", async () => {
    reply({ state: "UNCERTAIN", reason: "insufficient_accuracy", accuracy_m: 80, accuracy_ok: false, distance_to_boundary_m: 60 });
    setup({ fix: fix({ accuracy: 80 }) });
    expect(screen.getByText(/±80 m/)).toHaveTextContent("(poor)");
    expect(screen.getByText(/Move into the open/)).toBeInTheDocument();
    expect(await screen.findByText(/isn't accurate enough/)).toBeInTheDocument();
  });

  it("doesn't call the server until an arena is saved, and says why", () => {
    const spy = vi.spyOn(globalThis, "fetch");
    setup({ arenaSaved: false });
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByText(/Save the area to check/)).toBeInTheDocument();
  });

  it("throttles server checks to one every few seconds", async () => {
    const spy = reply({ state: "INSIDE", reason: null, accuracy_m: 12, accuracy_ok: true, distance_to_boundary_m: 60 });
    const { rerender } = setup();
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const again = (f: Fix) =>
      rerender(
        <QueryClientProvider client={new QueryClient()}>
          <LocationStatus roomId="r1" enabled onToggle={vi.fn()} status="active" fix={f} thresholdM={30} arenaSaved />
        </QueryClientProvider>,
      );
    again(fix({ timestamp: 101_000 })); // 1 s later: skipped
    expect(spy).toHaveBeenCalledTimes(1);
    again(fix({ timestamp: 106_000 })); // 6 s later: checked
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  });

  it("explains a blocked location permission and offers the toggle", async () => {
    const { onToggle } = setup({ status: "denied", fix: null, arenaSaved: false });
    expect(screen.getByText(/Location is blocked/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Stop showing my location" }));
    expect(onToggle).toHaveBeenCalled();
  });
});

describe("useGeolocation", () => {
  const watchPosition = vi.fn();
  const clearWatch = vi.fn();
  beforeEach(() => {
    watchPosition.mockReset();
    clearWatch.mockReset();
    watchPosition.mockReturnValue(7);
    vi.stubGlobal("navigator", { geolocation: { watchPosition, clearWatch } });
  });
  afterEach(() => {
    cleanup(); // unmount hooks while the stubbed navigator still exists
    vi.unstubAllGlobals();
  });

  it("stays idle and never touches the browser while disabled", () => {
    const { result } = renderHook(() => useGeolocation(false));
    expect(result.current).toEqual({ status: "idle", fix: null });
    expect(watchPosition).not.toHaveBeenCalled();
  });

  it("reports requesting, then active with the fix, and stops watching on disable", () => {
    const { result, rerender } = renderHook(({ on }) => useGeolocation(on), { initialProps: { on: true } });
    expect(result.current.status).toBe("requesting");
    act(() => watchPosition.mock.calls[0][0]({ coords: { latitude: 1, longitude: 2, accuracy: 9 }, timestamp: 5 }));
    expect(result.current).toEqual({ status: "active", fix: { latitude: 1, longitude: 2, accuracy: 9, timestamp: 5 } });
    rerender({ on: false });
    expect(clearWatch).toHaveBeenCalledWith(7);
    expect(result.current).toEqual({ status: "idle", fix: null });
  });

  it("distinguishes a denied permission from other failures", () => {
    const { result } = renderHook(() => useGeolocation(true));
    act(() => watchPosition.mock.calls[0][1]({ code: 1, PERMISSION_DENIED: 1 }));
    expect(result.current.status).toBe("denied");
  });

  it("reports unavailable when the browser has no geolocation", () => {
    vi.stubGlobal("navigator", {});
    const { result } = renderHook(() => useGeolocation(true));
    expect(result.current.status).toBe("unavailable");
  });
});

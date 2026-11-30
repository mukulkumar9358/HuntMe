import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ArenaEditor } from "@/components/arena/ArenaEditor";
import type { Polygon } from "@/types/api";

const h = vi.hoisted(() => ({
  props: { current: null as null | Record<string, unknown> },
  handle: { draw: vi.fn(), edit: vi.fn(), remove: vi.fn(), cancel: vi.fn() },
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/components/map/ArenaMap", async () => {
  const React = await import("react");
  const ArenaMap = React.forwardRef((props: Record<string, unknown>, ref) => {
    React.useImperativeHandle(ref, () => h.handle);
    h.props.current = props;
    return <div data-testid="map" data-readonly={String(!!props.readOnly)} />;
  });
  ArenaMap.displayName = "ArenaMapStub";
  return { ArenaMap, default: ArenaMap };
});

const ROOM_ID = "11111111-1111-1111-1111-111111111111";
const poly: Polygon = { type: "Polygon", coordinates: [[[77.32, 28.57], [77.322, 28.57], [77.322, 28.572], [77.32, 28.572], [77.32, 28.57]]] };
const metrics = { area_m2: 43_373, perimeter_m: 833, width_m: 195.6, height_m: 221.2, centroid_lat: 28.571, centroid_lng: 77.321, vertices: 4 };
const savedArena = { id: "a1", name: "The Park", boundary: poly, metrics, zone_stages: [], updated_at: "" };

interface Opts {
  host?: boolean;
  shrinking?: boolean;
  arena?: typeof savedArena | null;
  validation?: unknown;
  putStatus?: number;
  putBody?: unknown;
}

function mockApi(o: Opts = {}) {
  const room = {
    id: ROOM_ID, room_name: "Friday Hunt", host_user_id: o.host === false ? "someone-else" : "u1", status: "WAITING",
    shrinking_zone_enabled: !!o.shrinking, hunt_duration_seconds: 600,
  };
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1", "");
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/users/me") return json(200, { id: "u1", username: "host", email: "h@x.com", avatar_url: null, created_at: "" });
    if (url === `/rooms/${ROOM_ID}`) return json(200, room);
    if (url === "/game-config")
      return json(200, { arena: { area_m2: { min: 2000, max: 2000000 }, max_vertices: 100, max_subzones: 3, warning_seconds: { min: 10, max: 300, default: 120 } }, gps_accuracy_threshold_m: 30 });
    if (url === "/map-config") return json(200, { provider: "openfreemap", style_url: "https://tiles.example/style" });
    if (url === `/rooms/${ROOM_ID}/arena/validate`) return json(200, o.validation ?? { valid: true, issues: [], arena: metrics, zone_stages: [] });
    if (url === `/rooms/${ROOM_ID}/arena` && method === "PUT") return json(o.putStatus ?? 200, o.putBody ?? savedArena);
    if (url === `/rooms/${ROOM_ID}/arena`) return o.arena ? json(200, o.arena) : json(404, { error: { code: "arena_not_found", message: "none" } });
    return json(404, { error: { code: "x", message: url } });
  });
  return calls;
}

function setup() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ArenaEditor roomId={ROOM_ID} />
    </QueryClientProvider>,
  );
}
const emit = (shapes: unknown) => act(() => (h.props.current!.onShapes as (s: unknown) => void)(shapes));
const SLOW = { timeout: 4000 }; // validation is debounced by 700 ms

afterEach(() => {
  vi.restoreAllMocks();
  Object.values(h.handle).forEach((f) => f.mockReset());
  h.push.mockReset();
});

describe("ArenaEditor (host)", () => {
  it("validates what's drawn, then saves it and returns to the lobby", async () => {
    const calls = mockApi();
    setup();
    const save = await screen.findByRole("button", { name: "Save playing area" });
    expect(save).toBeDisabled(); // nothing drawn yet
    expect(screen.getByText(/Search for your location/)).toBeInTheDocument();

    emit({ arena: poly, zones: [] });
    expect(await screen.findByText("This area works.", undefined, SLOW)).toBeInTheDocument();
    expect(screen.getByText("4.3 ha")).toBeInTheDocument();
    expect(screen.getByText("196 × 221 m")).toBeInTheDocument();
    expect(save).toBeEnabled();

    await userEvent.click(save);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(`/lobby/${ROOM_ID}`));
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.body).toEqual({ name: "Friday Hunt", boundary: poly, zone_stages: [] }); // name defaults to the room's
  });

  it("shows the server's reasons and keeps Save disabled for an invalid shape", async () => {
    mockApi({ validation: { valid: false, issues: [{ code: "invalid_shape", message: "The outline crosses itself. Drag a corner so the lines don't overlap.", stage: null }], arena: null, zone_stages: [] } });
    setup();
    await screen.findByRole("button", { name: "Save playing area" });
    emit({ arena: poly, zones: [] });
    expect(await screen.findByText(/crosses itself/, undefined, SLOW)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save playing area" })).toBeDisabled();
    expect(screen.queryByText("This area works.")).not.toBeInTheDocument();
  });

  it("surfaces a server rejection at save time and doesn't navigate", async () => {
    mockApi({
      putStatus: 422,
      putBody: { error: { code: "invalid_arena", message: "That area can't be used yet.", details: [{ code: "too_large", message: "The area is too large (maximum 2.0 km²).", stage: null }] } },
    });
    setup();
    await screen.findByRole("button", { name: "Save playing area" });
    emit({ arena: poly, zones: [] });
    await screen.findByText("This area works.", undefined, SLOW);
    await userEvent.click(screen.getByRole("button", { name: "Save playing area" }));
    expect(await screen.findByText(/too large/)).toBeInTheDocument();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("drives the map: draw, cancel while drawing, adjust corners", async () => {
    mockApi({ arena: savedArena });
    setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Redraw area" }));
    expect(h.handle.draw).toHaveBeenCalledWith({ role: "arena" });

    act(() => (h.props.current!.onMode as (m: string) => void)("drawing"));
    expect(screen.getByText(/Tap each corner/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(h.handle.cancel).toHaveBeenCalled();

    act(() => (h.props.current!.onMode as (m: string) => void)("idle"));
    await user.click(screen.getByRole("button", { name: "Adjust corners" }));
    expect(h.handle.edit).toHaveBeenCalled();
  });

  it("only offers safe zones when the shrinking zone is on, and needs every zone outlined", async () => {
    mockApi({ shrinking: true });
    setup();
    await screen.findByRole("button", { name: "Save playing area" });
    expect(screen.getByRole("button", { name: "Add safe zone" })).toBeDisabled(); // no arena yet
    emit({ arena: poly, zones: [] });
    await userEvent.click(screen.getByRole("button", { name: "Add safe zone" }));
    expect(screen.getByRole("heading", { name: "Safe zone 1" })).toBeInTheDocument();
    expect(screen.getByText("Not drawn yet")).toBeInTheDocument();
    expect(screen.getByText(/Draw an outline for every safe zone/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save playing area" })).toBeDisabled();
    expect(await screen.findByLabelText("Starts after (s)")).toHaveValue(180);

    await userEvent.click(screen.getByRole("button", { name: "Draw outline" }));
    expect(h.handle.draw).toHaveBeenCalledWith({ role: "zone", index: 0 });
    await userEvent.click(screen.getByRole("button", { name: "Remove last zone" }));
    expect(h.handle.remove).toHaveBeenCalledWith({ role: "zone", index: 0 });
    expect(screen.queryByRole("heading", { name: "Safe zone 1" })).not.toBeInTheDocument();
  });

  it("hides the zone panel entirely when the shrinking zone is off", async () => {
    mockApi({ shrinking: false });
    setup();
    await screen.findByRole("button", { name: "Save playing area" });
    expect(screen.queryByRole("heading", { name: "Safe zones" })).not.toBeInTheDocument();
  });
});

describe("ArenaEditor (other players)", () => {
  it("is read-only: no drawing, no search, no save", async () => {
    mockApi({ host: false, arena: savedArena });
    setup();
    expect(await screen.findByRole("heading", { name: "Playing area" })).toBeInTheDocument();
    expect(await screen.findByTestId("map")).toHaveAttribute("data-readonly", "true");
    const details = screen.getByRole("region", { name: "The Park" });
    expect(within(details).getByText("4.3 ha")).toBeInTheDocument();
    for (const name of [/draw/i, /redraw/i, /save/i]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
  });

  it("says when the host hasn't chosen an area yet", async () => {
    mockApi({ host: false, arena: null });
    setup();
    expect(await screen.findByText(/host hasn't set a playing area yet/)).toBeInTheDocument();
  });
});

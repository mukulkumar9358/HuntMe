import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PlaceSearch, searchErrorMessage } from "@/components/arena/PlaceSearch";
import { ApiError } from "@/services/api";

const place = { name: "Greater Noida, Uttar Pradesh, India", latitude: 28.57, longitude: 77.32, bbox: [77.3, 28.4, 77.6, 28.7], kind: "city" };

function setup(onPick = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PlaceSearch onPick={onPick} />
    </QueryClientProvider>,
  );
  return onPick;
}
const reply = (status: number, body: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));

afterEach(() => vi.restoreAllMocks());

describe("PlaceSearch", () => {
  it("searches only on submit, shows results with attribution, and reports the pick", async () => {
    const spy = reply(200, { results: [place], attribution: "© OpenStreetMap contributors" });
    const onPick = setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search for a place"), "Greater Noida");
    expect(spy).not.toHaveBeenCalled(); // no search-as-you-type
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(spy.mock.calls[0][0]).toBe("/api/v1/geocode?q=Greater%20Noida");
    await user.click(await screen.findByRole("button", { name: place.name }));
    expect(onPick).toHaveBeenCalledWith(place);
    expect(screen.getByText(/OpenStreetMap contributors/)).toBeInTheDocument();
  });

  it("refuses very short queries without calling the server", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search for a place"), "ab");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Type at least 3 characters.")).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("says so when nothing matches", async () => {
    reply(200, { results: [], attribution: "x" });
    setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search for a place"), "zzzzzz");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText(/No places found/)).toBeInTheDocument();
  });

  it("shows a friendly message when the search is busy", async () => {
    reply(429, { error: { code: "geocode_busy", message: "Search is busy. Try again in a moment." } });
    setup();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search for a place"), "somewhere");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/busy/i);
  });
});

describe("searchErrorMessage", () => {
  it.each([
    ["geocode_busy", /busy/i],
    ["rate_limited", /too quickly/i],
    ["geocoder_unavailable", /still pan and zoom/i],
  ])("%s", (code, expected) => expect(searchErrorMessage(new ApiError(429, code, "x"))).toMatch(expected));
  it("falls back for unknown errors", () => expect(searchErrorMessage(new Error("x"))).toMatch(/try again/i));
});

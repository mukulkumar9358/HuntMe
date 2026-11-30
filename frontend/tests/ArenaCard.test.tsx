import { render, screen } from "@testing-library/react";

import { ArenaCard } from "@/components/lobby/ArenaCard";
import type { RoomDetail } from "@/types/api";

const room = (arena: RoomDetail["arena"]) => ({ id: "11111111-1111-1111-1111-111111111111", arena }) as RoomDetail;
const withArena = { name: "The Park", area_m2: 43_373, zone_count: 2 };

describe("ArenaCard", () => {
  it("prompts the host to choose an area, linking to the editor", () => {
    render(<ArenaCard room={room(null)} viewerIsHost />);
    expect(screen.getByRole("link", { name: "Choose the area" })).toHaveAttribute("href", "/create-room/arena?roomId=11111111-1111-1111-1111-111111111111");
  });
  it("tells other players to wait, with no link", () => {
    render(<ArenaCard room={room(null)} viewerIsHost={false} />);
    expect(screen.getByText(/hasn't chosen the playing area yet/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
  it("summarises a saved arena for everyone, with an action that fits the role", () => {
    const { rerender } = render(<ArenaCard room={room(withArena)} viewerIsHost />);
    expect(screen.getByText("The Park")).toBeInTheDocument();
    expect(screen.getByText(/4\.3 ha, 2 safe zones/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View or change area" })).toBeInTheDocument();
    rerender(<ArenaCard room={room({ ...withArena, zone_count: 1 })} viewerIsHost={false} />);
    expect(screen.getByText(/1 safe zone$/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View on map" })).toBeInTheDocument();
  });
});

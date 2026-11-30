import Link from "next/link";

import { primaryButton, secondaryButton } from "@/components/common/buttons";
import { formatArea } from "@/lib/arena";
import type { RoomDetail } from "@/types/api";

/** Where the lobby shows (and links to) the playing area. */
export function ArenaCard({ room, viewerIsHost }: { room: RoomDetail; viewerIsHost: boolean }) {
  const href = `/create-room/arena?roomId=${room.id}`;
  const arena = room.arena;
  return (
    <section aria-labelledby="arena-heading" className="rounded-xl border border-line bg-panel p-5">
      <h2 id="arena-heading" className="font-display text-xl font-bold">
        Playing area
      </h2>
      {arena ? (
        <>
          <p className="mt-2 font-semibold">{arena.name}</p>
          <p className="text-sm text-muted">
            {formatArea(arena.area_m2)}
            {arena.zone_count > 0 ? `, ${arena.zone_count} safe ${arena.zone_count === 1 ? "zone" : "zones"}` : ""}
          </p>
          <Link href={href} className={`${secondaryButton} mt-3 w-full`}>
            {viewerIsHost ? "View or change area" : "View on map"}
          </Link>
        </>
      ) : viewerIsHost ? (
        <>
          <p className="mt-2 text-sm text-muted">Choose where you&apos;ll play. The game can&apos;t start until this is set.</p>
          <Link href={href} className={`${primaryButton} mt-3 w-full`}>
            Choose the area
          </Link>
        </>
      ) : (
        <p className="mt-2 text-sm text-muted">The host hasn&apos;t chosen the playing area yet.</p>
      )}
    </section>
  );
}

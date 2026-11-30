"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { secondaryButton } from "@/components/common/buttons";
import { ArenaEditor } from "@/components/arena/ArenaEditor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ArenaPageContent() {
  const roomId = useSearchParams().get("roomId");
  if (!roomId || !UUID.test(roomId)) {
    return (
      <div className="mx-auto max-w-xl px-5 py-16">
        <h1 className="font-display text-3xl font-bold">No room selected</h1>
        <p className="mt-3 text-muted">Create a room first, then choose its playing area.</p>
        <Link href="/create-room" className={`${secondaryButton} mt-6`}>
          Create a game
        </Link>
      </div>
    );
  }
  return <ArenaEditor roomId={roomId} />;
}

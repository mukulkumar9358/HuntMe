import type { Metadata } from "next";
import { Suspense } from "react";

import { RequireAuth } from "@/components/common/RequireAuth";
import { JoinRoomForm } from "@/components/lobby/JoinRoomForm";

export const metadata: Metadata = { title: "Join game" };

export default function JoinRoomPage() {
  return (
    <RequireAuth>
      <div className="mx-auto w-full max-w-md px-5 pb-20 pt-10 sm:pt-14">
        <h1 className="font-display text-4xl font-bold tracking-tight">Join a game</h1>
        <p className="mb-8 mt-2 text-muted">Enter the code your host shared with you.</p>
        <Suspense>
          <JoinRoomForm />
        </Suspense>
      </div>
    </RequireAuth>
  );
}

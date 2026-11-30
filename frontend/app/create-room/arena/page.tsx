import type { Metadata } from "next";
import { Suspense } from "react";

import { ArenaPageContent } from "@/components/arena/ArenaPageContent";
import { RequireAuth } from "@/components/common/RequireAuth";

export const metadata: Metadata = { title: "Playing area" };

export default function ArenaPage() {
  return (
    <RequireAuth>
      <Suspense>
        <ArenaPageContent />
      </Suspense>
    </RequireAuth>
  );
}

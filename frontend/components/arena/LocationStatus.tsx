"use client";

import { useEffect, useRef } from "react";

import { secondaryButton } from "@/components/common/buttons";
import { useCheckPosition } from "@/hooks/useArena";
import { type Fix, type GeoStatus } from "@/hooks/useGeolocation";
import { accuracyLevel, positionMessage } from "@/lib/arena";

const CHECK_EVERY_MS = 5_000;
const LEVEL_STYLE = { good: "text-green", fair: "text-amber", poor: "text-red" } as const;
const LEVEL_TEXT = { good: "good", fair: "fair", poor: "poor" } as const;

interface Props {
  roomId: string;
  enabled: boolean;
  onToggle: () => void;
  status: GeoStatus;
  fix: Fix | null;
  thresholdM: number;
  /** Only ask the server for inside/outside once an arena has been saved. */
  arenaSaved: boolean;
}

export function LocationStatus({ roomId, enabled, onToggle, status, fix, thresholdM, arenaSaved }: Props) {
  const check = useCheckPosition(roomId);
  const lastCheck = useRef(0);

  useEffect(() => {
    if (!enabled || !arenaSaved || !fix) return;
    if (fix.timestamp - lastCheck.current < CHECK_EVERY_MS && lastCheck.current !== 0) return;
    lastCheck.current = fix.timestamp;
    check.mutate({ latitude: fix.latitude, longitude: fix.longitude, accuracy: fix.accuracy });
    // `check` is a stable mutation object; re-running on every fix is exactly what we want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, arenaSaved, fix]);

  const level = fix ? accuracyLevel(fix.accuracy, thresholdM) : null;

  return (
    <section aria-labelledby="loc-heading" className="rounded-xl border border-line bg-panel p-4">
      <h2 id="loc-heading" className="font-display text-lg font-bold">
        Your location
      </h2>
      <button type="button" className={`${secondaryButton} mt-2 !px-3 !py-1.5 !text-sm`} onClick={onToggle}>
        {enabled ? "Stop showing my location" : "Show my location"}
      </button>
      <div role="status" aria-live="polite" className="mt-3 space-y-1 text-sm">
        {status === "requesting" && <p className="text-muted">Finding you…</p>}
        {status === "denied" && <p className="text-red">Location is blocked. Allow it in your browser settings to see yourself on the map.</p>}
        {status === "unavailable" && <p className="text-amber">Your device couldn&apos;t get a location right now.</p>}
        {fix && level && (
          <p>
            Accuracy ±{Math.round(fix.accuracy)} m <span className={LEVEL_STYLE[level]}>({LEVEL_TEXT[level]})</span>
          </p>
        )}
        {fix && level === "poor" && <p className="text-muted">Move into the open for a better signal.</p>}
        {enabled && !arenaSaved && fix && <p className="text-muted">Save the area to check whether you&apos;re inside it.</p>}
        {check.data && enabled && <p className="font-semibold">{positionMessage(check.data.state, check.data.reason)}</p>}
        {check.isError && <p className="text-muted">Couldn&apos;t check your position against the area.</p>}
      </div>
      <p className="mt-2 text-xs text-muted">GPS can be off by several metres, so being near the edge is never treated as a mistake.</p>
    </section>
  );
}

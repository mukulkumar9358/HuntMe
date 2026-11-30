"use client";

import { useEffect, useState } from "react";

export interface Fix {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
}

export type GeoStatus = "idle" | "requesting" | "active" | "denied" | "unavailable";

interface Raw {
  status: "idle" | "active" | "denied" | "unavailable";
  fix: Fix | null;
}

const IDLE: Raw = { status: "idle", fix: null };

/**
 * Watches the device position while `enabled`. Only works while the page is open and in the foreground,
 * which is how the game is designed to be played. Nothing is stored or sent from here.
 */
export function useGeolocation(enabled: boolean): { status: GeoStatus; fix: Fix | null } {
  const [raw, setRaw] = useState<Raw>(IDLE);
  const supported = typeof navigator !== "undefined" && "geolocation" in navigator;

  useEffect(() => {
    if (!enabled || !supported) return;
    const id = navigator.geolocation.watchPosition(
      (p) =>
        setRaw({
          status: "active",
          fix: { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy, timestamp: p.timestamp },
        }),
      (err) => setRaw((prev) => ({ ...prev, status: err.code === err.PERMISSION_DENIED ? "denied" : "unavailable" })),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 },
    );
    return () => {
      navigator.geolocation.clearWatch(id);
      setRaw(IDLE);
    };
  }, [enabled, supported]);

  if (!enabled) return { status: "idle", fix: null };
  if (!supported) return { status: "unavailable", fix: null };
  return { status: raw.status === "idle" ? "requesting" : raw.status, fix: raw.fix };
}

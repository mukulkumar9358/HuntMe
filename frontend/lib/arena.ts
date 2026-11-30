import type { ArenaMetrics, ArenaPayload, ArenaValidation, Polygon, Ring } from "@/types/api";

/** What the map reports back: the arena outline and one outline per safe zone (null = not drawn yet). */
export interface Shapes {
  arena: Polygon | null;
  zones: (Polygon | null)[];
}

export interface ZoneTiming {
  activation_offset_seconds: number;
  warning_seconds: number;
}

export const EMPTY_SHAPES: Shapes = { arena: null, zones: [] };

interface SnapshotFeature {
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
}

function isRing(v: unknown): v is Ring {
  return Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length >= 2 && typeof p[0] === "number" && typeof p[1] === "number");
}

/**
 * Turn the drawing library's feature list into our shapes. Ignores helper features (coordinate points, the
 * closing point) and any polygon still being drawn, so half-finished outlines never reach validation.
 */
export function shapesFromSnapshot(features: SnapshotFeature[], zoneCount: number): Shapes {
  const shapes: Shapes = { arena: null, zones: Array.from({ length: zoneCount }, () => null) };
  for (const f of features) {
    if (f.geometry.type !== "Polygon" || f.properties.mode !== "polygon" || f.properties.currentlyDrawing) continue;
    const coords = f.geometry.coordinates;
    if (!Array.isArray(coords) || !isRing(coords[0])) continue;
    const polygon: Polygon = { type: "Polygon", coordinates: [coords[0].map(([lng, lat]) => [lng, lat] as [number, number])] };
    if (f.properties.role === "arena") shapes.arena = polygon;
    else if (f.properties.role === "zone" && typeof f.properties.zone === "number" && f.properties.zone < zoneCount) shapes.zones[f.properties.zone] = polygon;
  }
  return shapes;
}

/** Everything is drawn and has timing, so the editor may submit. */
export function missingZoneOutlines(shapes: Shapes): number[] {
  return shapes.zones.map((z, i) => (z === null ? i : -1)).filter((i) => i >= 0);
}

export function buildPayload(name: string, shapes: Shapes, timings: ZoneTiming[]): ArenaPayload | null {
  if (!shapes.arena) return null;
  const zone_stages = [];
  for (let i = 0; i < shapes.zones.length; i++) {
    const boundary = shapes.zones[i];
    if (!boundary) return null; // a zone with no outline can't be validated or saved
    zone_stages.push({ boundary, ...timings[i] });
  }
  const trimmed = name.trim();
  return { ...(trimmed ? { name: trimmed } : {}), boundary: shapes.arena, zone_stages };
}

export function bboxOf(polygon: Polygon): [number, number, number, number] {
  let w = 180, s = 90, e = -180, n = -90;
  for (const [lng, lat] of polygon.coordinates[0]) {
    w = Math.min(w, lng); e = Math.max(e, lng); s = Math.min(s, lat); n = Math.max(n, lat);
  }
  return [w, s, e, n];
}

export function formatArea(m2: number): string {
  if (m2 >= 1_000_000) return `${(m2 / 1_000_000).toFixed(2)} km²`;
  if (m2 >= 10_000) return `${(m2 / 10_000).toFixed(1)} ha`;
  return `${Math.round(m2).toLocaleString("en-US")} m²`;
}

export function formatSize(m: Pick<ArenaMetrics, "width_m" | "height_m">): string {
  return `${Math.round(m.width_m)} × ${Math.round(m.height_m)} m`;
}

export type AccuracyLevel = "good" | "fair" | "poor";

/** Good within the server's threshold, fair within double it, otherwise poor. */
export function accuracyLevel(accuracyM: number, thresholdM: number): AccuracyLevel {
  if (accuracyM <= thresholdM) return "good";
  return accuracyM <= thresholdM * 2 ? "fair" : "poor";
}

export function positionMessage(state: "INSIDE" | "OUTSIDE" | "UNCERTAIN", reason: string | null): string {
  if (state === "INSIDE") return "You're inside the playing area.";
  if (state === "OUTSIDE") return "You're outside the playing area.";
  return reason === "near_boundary"
    ? "You're close to the edge, so we can't tell which side you're on."
    : "Your GPS signal isn't accurate enough to tell. Try stepping into the open.";
}

export function issuesForStage(validation: ArenaValidation | null, stage: number | null) {
  return (validation?.issues ?? []).filter((i) => i.stage === stage);
}

export function defaultZoneTiming(index: number, huntSeconds: number, warning: number): ZoneTiming {
  const offset = Math.min((index + 1) * 180, Math.max(huntSeconds - 30, warning));
  return { activation_offset_seconds: offset, warning_seconds: warning };
}

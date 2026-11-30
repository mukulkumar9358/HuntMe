import {
  accuracyLevel, bboxOf, buildPayload, defaultZoneTiming, formatArea, formatSize, missingZoneOutlines, positionMessage, shapesFromSnapshot,
} from "@/lib/arena";
import type { Polygon } from "@/types/api";

const poly = (x: number): Polygon => ({ type: "Polygon", coordinates: [[[x, 1], [x + 1, 1], [x + 1, 2], [x, 2], [x, 1]]] });
const feature = (geometry: unknown, properties: Record<string, unknown>) => ({ geometry, properties }) as never;

describe("shapesFromSnapshot", () => {
  it("separates the arena from numbered zones and ignores drawing helpers", () => {
    const features = [
      feature(poly(0), { mode: "polygon", role: "arena" }),
      feature(poly(10), { mode: "polygon", role: "zone", zone: 1 }),
      feature(poly(20), { mode: "polygon", role: "zone", zone: 0 }),
      feature({ type: "Point", coordinates: [1, 1] }, { mode: "polygon", role: "arena" }), // coordinate handle
      feature(poly(30), { mode: "polygon", role: "arena", currentlyDrawing: true }), // half-drawn
      feature(poly(40), { mode: "polygon" }), // never tagged with a role
      feature(poly(50), { mode: "select", role: "arena" }), // not a polygon-mode feature
      feature(poly(60), { mode: "polygon", role: "zone", zone: 7 }), // beyond the known zones
    ];
    const s = shapesFromSnapshot(features, 2);
    expect(s.arena?.coordinates[0][0]).toEqual([0, 1]);
    expect(s.zones).toHaveLength(2);
    expect(s.zones[0]?.coordinates[0][0]).toEqual([20, 1]);
    expect(s.zones[1]?.coordinates[0][0]).toEqual([10, 1]);
  });

  it("leaves undrawn zones as null and handles an empty map", () => {
    expect(shapesFromSnapshot([], 3)).toEqual({ arena: null, zones: [null, null, null] });
  });

  it("skips malformed geometry instead of throwing", () => {
    const bad = [feature({ type: "Polygon", coordinates: [["x"]] }, { mode: "polygon", role: "arena" }), feature({ type: "Polygon", coordinates: "no" }, { mode: "polygon", role: "arena" })];
    expect(shapesFromSnapshot(bad, 0).arena).toBeNull();
  });
});

describe("buildPayload", () => {
  const timings = [{ activation_offset_seconds: 120, warning_seconds: 60 }];
  it("returns null until there is an arena and every zone has an outline", () => {
    expect(buildPayload("x", { arena: null, zones: [] }, [])).toBeNull();
    expect(buildPayload("x", { arena: poly(0), zones: [null] }, timings)).toBeNull();
    expect(missingZoneOutlines({ arena: poly(0), zones: [poly(1), null, null] })).toEqual([1, 2]);
  });
  it("merges timings, trims the name and omits an empty one", () => {
    const p = buildPayload("  The Park ", { arena: poly(0), zones: [poly(1)] }, timings)!;
    expect(p.name).toBe("The Park");
    expect(p.zone_stages).toEqual([{ boundary: poly(1), activation_offset_seconds: 120, warning_seconds: 60 }]);
    expect(buildPayload("   ", { arena: poly(0), zones: [] }, [])).not.toHaveProperty("name");
  });
});

describe("formatting and classification", () => {
  it("bboxOf returns [west, south, east, north]", () => expect(bboxOf(poly(5))).toEqual([5, 1, 6, 2]));
  it.each([[850, "850 m²"], [43_373, "4.3 ha"], [2_500_000, "2.50 km²"], [12_345, "1.2 ha"]])("formatArea(%d) = %s", (m2, out) => expect(formatArea(m2)).toBe(out));
  it("formatSize rounds each side", () => expect(formatSize({ width_m: 195.6, height_m: 221.2 })).toBe("196 × 221 m"));
  it.each([[10, "good"], [30, "good"], [31, "fair"], [60, "fair"], [61, "poor"]])("accuracy %d m is %s", (m, level) => expect(accuracyLevel(m, 30)).toBe(level));
  it("explains each position state", () => {
    expect(positionMessage("INSIDE", null)).toMatch(/inside/);
    expect(positionMessage("OUTSIDE", null)).toMatch(/outside/);
    expect(positionMessage("UNCERTAIN", "near_boundary")).toMatch(/edge/);
    expect(positionMessage("UNCERTAIN", "insufficient_accuracy")).toMatch(/accurate/);
  });
  it("picks sensible default zone timings that stay inside the hunt", () => {
    expect(defaultZoneTiming(0, 600, 120)).toEqual({ activation_offset_seconds: 180, warning_seconds: 120 });
    expect(defaultZoneTiming(2, 600, 120).activation_offset_seconds).toBe(540);
    expect(defaultZoneTiming(2, 400, 120).activation_offset_seconds).toBeLessThan(400);
  });
});

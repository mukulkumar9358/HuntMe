"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import * as maplibregl from "maplibre-gl";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode, type GeoJSONStoreFeatures } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";

import { type Shapes, bboxOf, shapesFromSnapshot } from "@/lib/arena";
import type { Polygon } from "@/types/api";
// Serve MapLibre's worker from public/ so Next.js/Turbopack does not rewrite
// the worker's sibling shared-module URL incorrectly.
maplibregl.setWorkerUrl(
  `/vendor/maplibre-gl/${maplibregl.getVersion()}/maplibre-gl-worker.mjs`,
);

const ARENA_COLOR = "#3b82f6";
const ZONE_COLOR = "#f59e0b";

export type DrawTarget = { role: "arena" } | { role: "zone"; index: number };
export type MapMode = "idle" | "drawing" | "editing";

export interface ArenaMapHandle {
  /** Start drawing a new outline (replacing any existing one for that target). */
  draw(target: DrawTarget): void;
  /** Leave drawing and let the user drag corners / midpoints of existing outlines. */
  edit(): void;
  remove(target: DrawTarget): void;
  cancel(): void;
}

export interface Focus {
  nonce: number; // change to re-trigger the same target
  bbox?: [number, number, number, number];
  center?: [number, number];
}

interface Props {
  styleUrl: string;
  readOnly?: boolean;
  arena: Polygon | null;
  zones: Polygon[];
  zoneCount: number;
  focus?: Focus | null;
  position?: { latitude: number; longitude: number } | null;
  onShapes?: (s: Shapes) => void;
  onMode?: (m: MapMode) => void;
  onError?: (message: string) => void;
}

const colorFor = (f: GeoJSONStoreFeatures): `#${string}` => (f.properties.role === "zone" ? ZONE_COLOR : ARENA_COLOR);

export const ArenaMap = forwardRef<ArenaMapHandle, Props>(function ArenaMap(props, ref) {
  const { styleUrl, readOnly = false, arena, zones, zoneCount, focus, position, onShapes, onMode, onError } = props;
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const drawRef = useRef<TerraDraw | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const pendingTarget = useRef<DrawTarget | null>(null);
  // Latest callbacks/props without re-creating the map.
  const cb = useRef({ onShapes, onMode, onError, zoneCount });
  cb.current = { onShapes, onMode, onError, zoneCount };
  const initial = useRef({ arena, zones, readOnly });

  const emit = () => {
    const draw = drawRef.current;
    if (draw) cb.current.onShapes?.(shapesFromSnapshot(draw.getSnapshot() as never, cb.current.zoneCount));
  };

  const idsFor = (target: DrawTarget): string[] =>
    (drawRef.current?.getSnapshot() ?? [])
      .filter((f) =>
        f.properties.mode === "polygon" &&
        (target.role === "arena" ? f.properties.role === "arena" : f.properties.role === "zone" && f.properties.zone === target.index),
      )
      .map((f) => String(f.id));

  useImperativeHandle(ref, () => ({
    draw(target) {
      const draw = drawRef.current;
      if (!draw) return;
      const existing = idsFor(target);
      if (existing.length) draw.removeFeatures(existing);
      pendingTarget.current = target;
      draw.setMode("polygon");
      cb.current.onMode?.("drawing");
      emit();
    },
    edit() {
      pendingTarget.current = null;
      drawRef.current?.setMode("select");
      cb.current.onMode?.("editing");
    },
    remove(target) {
      const ids = idsFor(target);
      if (ids.length) drawRef.current?.removeFeatures(ids);
      emit();
    },
    cancel() {
      pendingTarget.current = null;
      drawRef.current?.setMode("select");
      cb.current.onMode?.("idle");
    },
  }));

  // ---- create the map once
  useEffect(() => {
    if (!container.current) return;
    const { arena: a0, zones: z0, readOnly: ro } = initial.current;
    const map = new maplibregl.Map({
      container: container.current,
      style: styleUrl,
      center: [0, 20],
      zoom: 1.5,
      attributionControl: { compact: true },
      // Touch: a page-scrolling map would fight the drawing gestures.
      cooperativeGestures: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

    let reportedError = false;
    map.on("error", (e) => {
      if (reportedError) return;
      reportedError = true;
      cb.current.onError?.(e.error?.message ?? "The map couldn't load.");
    });

    map.on("load", () => {
      if (a0) map.fitBounds(bboxOf(a0), { padding: 48, maxZoom: 18, animate: false });

      if (ro) {
        // Viewers get plain, non-editable layers.
        const features = [
          ...(a0 ? [{ type: "Feature" as const, geometry: a0, properties: { role: "arena" } }] : []),
          ...z0.map((g) => ({ type: "Feature" as const, geometry: g, properties: { role: "zone" } })),
        ];
        map.addSource("shapes", { type: "geojson", data: { type: "FeatureCollection", features } });
        const color = ["match", ["get", "role"], "zone", ZONE_COLOR, ARENA_COLOR] as maplibregl.ExpressionSpecification;
        map.addLayer({ id: "shapes-fill", type: "fill", source: "shapes", paint: { "fill-color": color, "fill-opacity": 0.18 } });
        map.addLayer({ id: "shapes-line", type: "line", source: "shapes", paint: { "line-color": color, "line-width": 3 } });
        return;
      }

      const draw = new TerraDraw({
        adapter: new TerraDrawMapLibreGLAdapter({ map }),
        modes: [
          new TerraDrawPolygonMode({
            styles: {
              fillColor: colorFor,
              outlineColor: colorFor,
              fillOpacity: 0.2,
              outlineWidth: 3,
              closingPointColor: "#f8fafc",
              closingPointWidth: 7,
            },
          }),
          new TerraDrawSelectMode({
            flags: {
              polygon: {
                feature: { draggable: true, coordinates: { midpoints: true, draggable: true, deletable: true } },
              },
            },
          }),
        ],
      });
      drawRef.current = draw;
      draw.start();

      draw.on("finish", (id, context) => {
        const target = pendingTarget.current;
        if (context.action === "draw" && target) {
          // Tag the new outline so we know whether it's the arena or a safe zone.
          draw.updateFeatureProperties(id, target.role === "arena" ? { role: "arena" } : { role: "zone", zone: target.index });
          pendingTarget.current = null;
          draw.setMode("select");
          draw.selectFeature(id);
          cb.current.onMode?.("editing");
        }
        emit();
      });
      draw.on("change", (_ids, type) => {
        if (type === "create" || type === "update" || type === "delete") emit();
      });

      const seed: GeoJSONStoreFeatures[] = [
        ...(a0 ? [{ type: "Feature" as const, geometry: a0, properties: { mode: "polygon", role: "arena" } }] : []),
        ...z0.map((g, zone) => ({ type: "Feature" as const, geometry: g, properties: { mode: "polygon", role: "zone", zone } })),
      ];
      if (seed.length) draw.addFeatures(seed);
      draw.setMode("select");
      emit();
    });

    return () => {
      markerRef.current?.remove();
      markerRef.current = null;
      try {
        drawRef.current?.stop();
      } catch {
        /* map may already be gone */
      }
      drawRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // The map is created exactly once; later changes flow through refs and the effects below.
  }, [styleUrl]);

  // ---- move the camera when asked (search result, "fit to arena")
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    if (focus.bbox) map.fitBounds(focus.bbox, { padding: 48, maxZoom: 17 });
    else if (focus.center) map.flyTo({ center: focus.center, zoom: 16 });
  }, [focus]);

  // ---- the viewer's own position
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!position) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (!markerRef.current) {
      const el = document.createElement("div");
      el.setAttribute("aria-hidden", "true");
      el.style.cssText = "width:16px;height:16px;border-radius:50%;background:#22c55e;border:3px solid #f8fafc;box-shadow:0 0 0 2px #22c55e55";
      markerRef.current = new maplibregl.Marker({ element: el }).setLngLat([position.longitude, position.latitude]).addTo(map);
    } else {
      markerRef.current.setLngLat([position.longitude, position.latitude]);
    }
  }, [position]);

  return <div ref={container} className="size-full" role="application" aria-label="Map of the playing area" />;
});

export default ArenaMap;

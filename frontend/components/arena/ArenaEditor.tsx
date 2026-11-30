"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ComponentType, type RefAttributes, Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { TextField } from "@/components/auth/TextField";
import { LocationStatus } from "@/components/arena/LocationStatus";
import { PlaceSearch } from "@/components/arena/PlaceSearch";
import { ZoneStagesPanel } from "@/components/arena/ZoneStagesPanel";
import { primaryButton, secondaryButton } from "@/components/common/buttons";
import type { ArenaMapHandle, Focus, MapMode } from "@/components/map/ArenaMap";
import { useArena, useMapConfig, useSaveArena, useValidateArena } from "@/hooks/useArena";
import { useMe } from "@/hooks/useAuth";
import { useGeolocation } from "@/hooks/useGeolocation";
import { useGameConfig, useRoom } from "@/hooks/useRooms";
import {
  type Shapes, type ZoneTiming, buildPayload, defaultZoneTiming, formatArea, formatSize,
} from "@/lib/arena";
import { ApiError } from "@/services/api";
import type { Arena, ArenaIssue, ArenaValidation, GameConfig, Place, Polygon, RoomDetail } from "@/types/api";

type MapProps = {
  styleUrl: string; readOnly?: boolean; arena: Polygon | null; zones: Polygon[]; zoneCount: number; focus?: Focus | null;
  position?: { latitude: number; longitude: number } | null; onShapes?: (s: Shapes) => void; onMode?: (m: MapMode) => void;
  onError?: (m: string) => void;
} & RefAttributes<ArenaMapHandle>;

/** MapLibre touches `window` at import time, so it's only ever loaded in the browser (see `mounted` below). */
const LazyMap = lazy(() => import("@/components/map/ArenaMap").then((m) => ({ default: m.ArenaMap as ComponentType<MapProps> })));

const subscribeNever = () => () => {};

const SAFETY = "Only outline places where you have permission to play. Keep the area clear of roads, railway tracks, rooftops, construction sites and private property.";

export function ArenaEditor({ roomId }: { roomId: string }) {
  const { data: user } = useMe();
  const { data: room, error: roomError } = useRoom(roomId, true);
  const { data: arena, isPending: arenaPending } = useArena(roomId);
  const { data: config } = useGameConfig();
  const { data: mapConfig, isError: mapConfigError } = useMapConfig();

  if (roomError instanceof ApiError && [403, 404].includes(roomError.status)) {
    return (
      <div className="mx-auto max-w-xl px-5 py-16">
        <h1 className="font-display text-3xl font-bold">You&apos;re not in this room</h1>
        <Link href="/" className={`${secondaryButton} mt-6`}>
          Back to home
        </Link>
      </div>
    );
  }
  if (mapConfigError) return <p className="px-5 py-16 text-center text-muted">Couldn&apos;t load the map settings. Try again in a moment.</p>;
  if (!room || !user || !config || !mapConfig || arenaPending) return <p className="px-5 py-16 text-center text-muted">Loading the map…</p>;

  return <EditorBody room={room} arena={arena ?? null} config={config} styleUrl={mapConfig.style_url} readOnly={user.id !== room.host_user_id || room.status !== "WAITING"} />;
}

interface BodyProps {
  room: RoomDetail;
  arena: Arena | null;
  config: GameConfig;
  styleUrl: string;
  readOnly: boolean;
}

function EditorBody({ room, arena, config, styleUrl, readOnly }: BodyProps) {
  const router = useRouter();
  // false during server render, true in the browser: keeps MapLibre out of SSR without an effect.
  const mounted = useSyncExternalStore(subscribeNever, () => true, () => false);
  const mapRef = useRef<ArenaMapHandle>(null);
  const save = useSaveArena(room.id);
  const validate = useValidateArena(room.id);

  const [shapes, setShapes] = useState<Shapes>(() => ({
    arena: arena?.boundary ?? null,
    zones: arena?.zone_stages.map((z) => z.boundary) ?? [],
  }));
  const [timings, setTimings] = useState<ZoneTiming[]>(
    () => arena?.zone_stages.map((z) => ({ activation_offset_seconds: z.activation_offset_seconds, warning_seconds: z.warning_seconds })) ?? [],
  );
  const [name, setName] = useState(arena?.name ?? room.room_name);
  const [mode, setMode] = useState<MapMode>("idle");
  const [focus, setFocus] = useState<Focus | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [validation, setValidation] = useState<{ key: string; result: ArenaValidation } | null>(null);
  const [saveIssues, setSaveIssues] = useState<ArenaIssue[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [locationOn, setLocationOn] = useState(false);
  const geo = useGeolocation(locationOn);

  // ---- live server-side validation, debounced; stale answers are ignored.
  const payload = useMemo(() => buildPayload(name, shapes, timings), [name, shapes, timings]);
  const payloadKey = payload ? JSON.stringify(payload) : "";
  const requestId = useRef(0);
  useEffect(() => {
    if (readOnly || !payload) return;
    const id = ++requestId.current;
    const timer = setTimeout(() => {
      validate
        .mutateAsync(payload)
        .then((result) => id === requestId.current && setValidation({ key: payloadKey, result }))
        .catch(() => id === requestId.current && setValidation(null));
    }, 700);
    return () => clearTimeout(timer);
    // `validate` is a stable mutation object; payloadKey captures every input that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadKey, readOnly]);

  const current = validation && validation.key === payloadKey ? validation.result : null;
  const checking = !!payload && !current;
  const canSave = !readOnly && !!payload && !!current?.valid && !save.isPending && mode !== "drawing";
  const hasArena = shapes.arena !== null;
  const zoneIssuesMissing = shapes.zones.some((z) => z === null);

  const onSave = async () => {
    if (!payload) return;
    setSaveError(null);
    setSaveIssues([]);
    try {
      await save.mutateAsync(payload);
      router.push(`/lobby/${room.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "invalid_arena") setSaveIssues((e.details as unknown as ArenaIssue[]) ?? []);
      else setSaveError(e instanceof ApiError ? e.message : "Couldn't save the area. Try again.");
    }
  };

  const pickPlace = (p: Place) => setFocus({ nonce: Date.now(), bbox: p.bbox });

  const addZone = () => {
    setShapes((s) => ({ ...s, zones: [...s.zones, null] }));
    setTimings((t) => [...t, defaultZoneTiming(t.length, room.hunt_duration_seconds, config.arena.warning_seconds.default ?? 120)]);
  };
  const removeLastZone = () => {
    const last = shapes.zones.length - 1;
    if (last < 0) return;
    mapRef.current?.remove({ role: "zone", index: last });
    setShapes((s) => ({ ...s, zones: s.zones.slice(0, -1) }));
    setTimings((t) => t.slice(0, -1));
  };

  const metrics = current?.arena ?? arena?.metrics ?? null;
  const issues = [...(current?.issues ?? []), ...saveIssues].filter((i, idx, all) => all.findIndex((o) => o.code === i.code && o.stage === i.stage) === idx);
  const arenaIssues = issues.filter((i) => i.stage === null);

  return (
    <div className="lg:grid lg:h-[calc(100dvh-4.5rem)] lg:grid-cols-[1fr_26rem]">
      <div className="relative h-[55dvh] min-h-80 border-y border-line lg:h-full lg:border-y-0 lg:border-r">
        {mounted ? (
          <Suspense fallback={<p className="p-6 text-muted">Loading the map…</p>}>
          <LazyMap
            ref={mapRef}
            styleUrl={styleUrl}
            readOnly={readOnly}
            arena={arena?.boundary ?? null}
            zones={arena?.zone_stages.map((z) => z.boundary) ?? []}
            zoneCount={shapes.zones.length}
            focus={focus}
            position={geo.fix}
            onShapes={setShapes}
            onMode={setMode}
            onError={setMapError}
          />
          </Suspense>
        ) : (
          <p className="p-6 text-muted">Loading the map…</p>
        )}
        {mapError && (
          <p role="alert" className="absolute inset-x-3 top-3 rounded-lg border border-red/50 bg-ink/90 px-4 py-2 text-sm">
            The map couldn&apos;t load fully ({mapError}). Check your connection and reload.
          </p>
        )}
      </div>

      <aside className="space-y-4 px-5 pb-16 pt-5 lg:overflow-y-auto">
        <div>
          <Link href={`/lobby/${room.id}`} className="text-sm text-blue-soft underline underline-offset-4">
            ← Back to lobby
          </Link>
          <h1 className="mt-2 font-display text-3xl font-bold tracking-tight">{readOnly ? "Playing area" : "Choose the playing area"}</h1>
          <p className="mt-1 text-sm text-muted">{SAFETY}</p>
        </div>

        {!readOnly && <PlaceSearch onPick={pickPlace} />}

        {!readOnly && (
          <section aria-labelledby="draw-heading" className="rounded-xl border border-line bg-panel p-4">
            <h2 id="draw-heading" className="font-display text-lg font-bold">
              Outline
            </h2>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={primaryButton + " !px-4 !py-2 !text-sm"} onClick={() => mapRef.current?.draw({ role: "arena" })} disabled={!mounted || mode === "drawing"}>
                {hasArena ? "Redraw area" : "Draw the area"}
              </button>
              {hasArena && mode !== "editing" && mode !== "drawing" && (
                <button type="button" className={`${secondaryButton} !px-4 !py-2 !text-sm`} onClick={() => mapRef.current?.edit()}>
                  Adjust corners
                </button>
              )}
              {mode === "drawing" && (
                <button type="button" className={`${secondaryButton} !px-4 !py-2 !text-sm`} onClick={() => mapRef.current?.cancel()}>
                  Cancel
                </button>
              )}
            </div>
            <p role="status" className="mt-2 text-sm text-muted">
              {mode === "drawing"
                ? "Tap each corner of the area. Tap the last point again to finish (or press Enter)."
                : mode === "editing"
                  ? "Drag a corner to move it, or drag a small midpoint dot to add a corner."
                  : hasArena
                    ? "Happy with the outline? Check the details below, then save."
                    : "Search for your location, then outline where you'll play."}
            </p>
            <div className="mt-3">
              <TextField label="Area name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </div>
          </section>
        )}

        <section aria-labelledby="details-heading" className="rounded-xl border border-line bg-panel p-4">
          <h2 id="details-heading" className="font-display text-lg font-bold">
            {readOnly ? (arena?.name ?? "No area yet") : "Details"}
          </h2>
          {metrics ? (
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted">Area</dt>
              <dd className="font-semibold">{formatArea(metrics.area_m2)}</dd>
              <dt className="text-muted">Size</dt>
              <dd className="font-semibold">{formatSize(metrics)}</dd>
              <dt className="text-muted">Corners</dt>
              <dd className="font-semibold">{metrics.vertices}</dd>
              <dt className="text-muted">Distance around</dt>
              <dd className="font-semibold">{Math.round(metrics.perimeter_m)} m</dd>
            </dl>
          ) : (
            <p className="mt-2 text-sm text-muted">{readOnly ? "The host hasn't set a playing area yet." : "Draw an outline to see its size."}</p>
          )}
          {!readOnly && checking && hasArena && <p className="mt-2 text-sm text-muted">Checking the shape…</p>}
          {!readOnly && current?.valid && <p className="mt-2 text-sm text-green">This area works.</p>}
          {arenaIssues.length > 0 && (
            <ul role="alert" className="mt-2 list-disc space-y-1 pl-5 text-sm text-red">
              {arenaIssues.map((i) => (
                <li key={i.code}>{i.message}</li>
              ))}
            </ul>
          )}
          {issues.filter((i) => i.stage !== null).length > 0 && shapes.zones.length === 0 && (
            <p className="mt-2 text-sm text-red">{issues.find((i) => i.stage !== null)?.message}</p>
          )}
        </section>

        {readOnly && (arena?.zone_stages.length ?? 0) > 0 && (
          <section className="rounded-xl border border-line bg-panel p-4">
            <h2 className="font-display text-lg font-bold">Safe zones</h2>
            <ul className="mt-2 space-y-1 text-sm">
              {arena?.zone_stages.map((z) => (
                <li key={z.stage_number} className="flex justify-between">
                  <span>Safe zone {z.stage_number - 1}</span>
                  <span className="text-muted">
                    from {Math.round(z.activation_offset_seconds / 60 * 10) / 10} min{z.metrics ? `, ${formatArea(z.metrics.area_m2)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {!readOnly && room.shrinking_zone_enabled && (
          <ZoneStagesPanel
            zones={shapes.zones}
            timings={timings}
            validation={current}
            maxZones={config.arena.max_subzones}
            hasArena={hasArena}
            onAdd={addZone}
            onRemoveLast={removeLastZone}
            onDraw={(i) => mapRef.current?.draw({ role: "zone", index: i })}
            onTiming={(i, patch) => setTimings((t) => t.map((x, idx) => (idx === i ? { ...x, ...patch } : x)))}
          />
        )}

        <LocationStatus
          roomId={room.id}
          enabled={locationOn}
          onToggle={() => setLocationOn((v) => !v)}
          status={geo.status}
          fix={geo.fix}
          thresholdM={config.gps_accuracy_threshold_m}
          arenaSaved={!!arena}
        />

        {!readOnly && (
          <div>
            {saveError && (
              <p role="alert" className="mb-2 text-sm text-red">
                {saveError}
              </p>
            )}
            {zoneIssuesMissing && <p className="mb-2 text-sm text-amber">Draw an outline for every safe zone, or remove the ones you don&apos;t need.</p>}
            <button type="button" className={`${primaryButton} w-full`} onClick={onSave} disabled={!canSave}>
              {save.isPending ? "Saving…" : "Save playing area"}
            </button>
            <p className="mt-2 text-sm text-muted">You can change the area any time before the game starts.</p>
          </div>
        )}
      </aside>
    </div>
  );
}

import { secondaryButton } from "@/components/common/buttons";
import { TextField } from "@/components/auth/TextField";
import { formatArea, issuesForStage, type ZoneTiming } from "@/lib/arena";
import type { ArenaValidation, Polygon } from "@/types/api";

interface Props {
  zones: (Polygon | null)[];
  timings: ZoneTiming[];
  validation: ArenaValidation | null;
  maxZones: number;
  hasArena: boolean;
  onAdd: () => void;
  onRemoveLast: () => void;
  onDraw: (index: number) => void;
  onTiming: (index: number, patch: Partial<ZoneTiming>) => void;
}

/** Host-approved safe zones. Each must sit inside the previous one; the server checks that. */
export function ZoneStagesPanel({ zones, timings, validation, maxZones, hasArena, onAdd, onRemoveLast, onDraw, onTiming }: Props) {
  return (
    <section aria-labelledby="zones-heading" className="rounded-xl border border-line bg-panel p-4">
      <h2 id="zones-heading" className="font-display text-lg font-bold">
        Safe zones
      </h2>
      <p className="mt-1 text-sm text-muted">
        The playing area shrinks into smaller areas you choose now, so nobody is ever pushed somewhere unsafe. Each zone sits inside the one before it.
      </p>

      <ol className="mt-3 space-y-4">
        {zones.map((outline, i) => {
          const n = i + 2;
          const metrics = validation?.zone_stages[i];
          return (
            <li key={n} className="rounded-lg border border-line p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">Safe zone {i + 1}</h3>
                <span className={`text-sm ${outline ? "text-green" : "text-amber"}`}>
                  {outline ? (metrics ? formatArea(metrics.area_m2) : "Outlined") : "Not drawn yet"}
                </span>
              </div>
              <button type="button" className={`${secondaryButton} mt-2 !px-3 !py-1.5 !text-sm`} disabled={!hasArena} onClick={() => onDraw(i)}>
                {outline ? "Redraw outline" : "Draw outline"}
              </button>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <TextField
                  label="Starts after (s)"
                  type="number"
                  inputMode="numeric"
                  id={`zone-${i}-offset`}
                  value={timings[i]?.activation_offset_seconds ?? ""}
                  onChange={(e) => onTiming(i, { activation_offset_seconds: Number(e.target.value) })}
                />
                <TextField
                  label="Warn before (s)"
                  type="number"
                  inputMode="numeric"
                  id={`zone-${i}-warning`}
                  value={timings[i]?.warning_seconds ?? ""}
                  onChange={(e) => onTiming(i, { warning_seconds: Number(e.target.value) })}
                />
              </div>
              <p className="mt-1 text-xs text-muted">Seconds counted from the start of the hunt.</p>
              {issuesForStage(validation, n).map((issue) => (
                <p key={issue.code} role="alert" className="mt-2 text-sm text-red">
                  {issue.message}
                </p>
              ))}
            </li>
          );
        })}
      </ol>

      <div className="mt-3 flex flex-wrap gap-2">
        {zones.length < maxZones && (
          <button type="button" className={`${secondaryButton} !px-3 !py-1.5 !text-sm`} onClick={onAdd} disabled={!hasArena}>
            Add safe zone
          </button>
        )}
        {zones.length > 0 && (
          <button type="button" className={`${secondaryButton} !px-3 !py-1.5 !text-sm`} onClick={onRemoveLast}>
            Remove last zone
          </button>
        )}
      </div>
      {!hasArena && <p className="mt-2 text-sm text-muted">Draw the main area first.</p>}
    </section>
  );
}

"use client";

import { useState } from "react";

import { secondaryButton } from "@/components/common/buttons";
import { useGeocode } from "@/hooks/useArena";
import { ApiError } from "@/services/api";
import type { Place } from "@/types/api";

export function searchErrorMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return "Search failed. Try again.";
  if (e.code === "geocode_busy") return "Search is busy right now. Try again in a moment.";
  if (e.code === "rate_limited") return "You're searching too quickly. Wait a minute.";
  if (e.code === "geocoder_unavailable") return "Place search is unavailable right now. You can still pan and zoom the map.";
  return e.message;
}

/**
 * Place search. Deliberately search-on-submit, not search-as-you-type: the free geocoder we use forbids
 * per-keystroke requests and allows one request per second for the whole app.
 */
export function PlaceSearch({ onPick }: { onPick: (p: Place) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Place[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const search = useGeocode();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const query = q.trim();
    if (query.length < 3) return setError("Type at least 3 characters.");
    setError(null);
    try {
      setResults((await search.mutateAsync(query)).results);
    } catch (err) {
      setResults(null);
      setError(searchErrorMessage(err));
    }
  };

  return (
    <div>
      <form onSubmit={submit} role="search" className="flex gap-2">
        <label htmlFor="place-search" className="sr-only">
          Search for a place
        </label>
        <input
          id="place-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search for a park, campus, street…"
          autoComplete="off"
          className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-4 py-2.5 text-text placeholder:text-muted"
        />
        <button type="submit" className={`${secondaryButton} !px-4 !py-2.5`} disabled={search.isPending}>
          {search.isPending ? "Searching…" : "Search"}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red">
          {error}
        </p>
      )}
      {results && (
        <div className="mt-2">
          {results.length === 0 ? (
            <p className="text-sm text-muted">No places found. Try a different name.</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line bg-panel">
              {results.map((p, i) => (
                <li key={`${p.latitude}-${p.longitude}-${i}`}>
                  <button type="button" onClick={() => onPick(p)} className="w-full px-3 py-2 text-left text-sm hover:bg-panel-raised">
                    {p.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1.5 text-xs text-muted">Search results © OpenStreetMap contributors</p>
        </div>
      )}
    </div>
  );
}

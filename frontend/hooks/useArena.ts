"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { roomKey } from "@/hooks/useRooms";
import { ApiError, api } from "@/services/api";
import type { Arena, ArenaPayload, ArenaValidation, GeocodeResponse, MapConfig, PositionCheck } from "@/types/api";

export const arenaKey = (roomId: string) => ["arena", roomId] as const;

export function useMapConfig() {
  return useQuery<MapConfig>({ queryKey: ["map-config"], queryFn: () => api<MapConfig>("/map-config"), staleTime: Infinity });
}

/** The saved arena, or null if the host hasn't set one yet. */
export function useArena(roomId: string) {
  return useQuery<Arena | null>({
    queryKey: arenaKey(roomId),
    queryFn: async () => {
      try {
        return await api<Arena>(`/rooms/${roomId}/arena`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    retry: false,
  });
}

export function useSaveArena(roomId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ArenaPayload) => api<Arena>(`/rooms/${roomId}/arena`, { method: "PUT", body: payload }),
    onSuccess: (arena) => {
      qc.setQueryData(arenaKey(roomId), arena);
      void qc.invalidateQueries({ queryKey: roomKey(roomId) });
    },
  });
}

export function useValidateArena(roomId: string) {
  return useMutation({
    mutationFn: (payload: ArenaPayload) => api<ArenaValidation>(`/rooms/${roomId}/arena/validate`, { method: "POST", body: payload }),
  });
}

export function useCheckPosition(roomId: string) {
  return useMutation({
    mutationFn: (p: { latitude: number; longitude: number; accuracy: number }) =>
      api<PositionCheck>(`/rooms/${roomId}/arena/check-position`, { method: "POST", body: p }),
  });
}

export function useGeocode() {
  return useMutation({ mutationFn: (q: string) => api<GeocodeResponse>(`/geocode?q=${encodeURIComponent(q)}`) });
}

"use client";

import { useFetch } from "@/hooks/use-fetch";
import type { PettyCashAnalytics } from "@/lib/petty-cash-analytics";
// ─── Analytics ─────────────────────────────────────────────────────────────────

export interface PettyCashAnalyticsFilters {
  dateFrom?: string;
  dateTo?: string;
  person?: string;
  head?: string;
}

export interface PettyCashAnalyticsResponse {
  data: PettyCashAnalytics;
  options: { people: { id: string; name: string }[]; heads: { id: string; name: string }[] };
  cash: { inBox: number; unaccounted: number } | null;
  scope: "all" | "own";
}

export function pettyCashAnalyticsParams(f: PettyCashAnalyticsFilters) {
  return {
    date_from: f.dateFrom,
    date_to: f.dateTo,
    // useFetch does not encode; names can hold "&".
    person: f.person && encodeURIComponent(f.person),
    head: f.head && encodeURIComponent(f.head),
  };
}

export function usePettyCashAnalytics(filters: PettyCashAnalyticsFilters) {
  return useFetch<PettyCashAnalyticsResponse | null>("/api/petty-cash/analytics", {
    params: pettyCashAnalyticsParams(filters),
    initialData: null,
    select: (json) => json as unknown as PettyCashAnalyticsResponse,
  });
}

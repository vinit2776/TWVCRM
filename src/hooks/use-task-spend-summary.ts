import { useCallback, useEffect, useState } from "react";
import type { SpendState } from "@/lib/task-spend";

export type TaskSpendSummary = Omit<SpendState, "contacts"> & {
  pr_id: string;
  pr_number: string;
  issue_number: string;
  amount: number;
  extra: number;
  buckets: SpendState["bucket"][];
};

/** Spend status keyed by ticket id. Null until loaded, or while spend is not set up. */
export function useTaskSpendSummary() {
  const [summary, setSummary] = useState<Record<string, TaskSpendSummary> | null>(null);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/facility/spend");
      if (res.ok) setSummary((await res.json()).data ?? null);
    } catch {
      // The pages work without spend chips; a failed load just leaves them out.
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  return { summary, reload };
}

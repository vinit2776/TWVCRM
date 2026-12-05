/**
 * Browser-safe: the pending items card imports this at runtime, so it may only
 * take types from case-activation, which reaches the server-only reminder code.
 */
import type { ActivationRequirement, RequirementTab } from "@/lib/case-activation";

/**
 * Where to go to move an item on: its own place when it can be done now, the
 * first thing holding it up when it is waiting, and the status change when only
 * marking the case active is left.
 */
export function shortcutFor(all: ActivationRequirement[], item: ActivationRequirement): RequirementTab | "status" | null {
  if (item.state === "done") return null;
  if (item.state === "pending") return item.tab ?? (item.key === "activation" ? "status" : null);
  // A signature held for money is unblocked in billing, not wherever is first in the list.
  if (item.key === "signature" && all.some((r) => r.key === "agreement" && r.state === "done") && all.some((r) => r.key === "payment" && r.state !== "done")) {
    return "billing";
  }
  return all.slice(0, all.indexOf(item)).find((r) => r.state === "pending" && r.tab)?.tab ?? null;
}

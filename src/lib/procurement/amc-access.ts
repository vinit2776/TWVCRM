/** Who may file a vendor's service report. Filing one unlocks that cycle's invoice. */
export const SERVICE_REPORT_ROLES = ["admin", "manager", "office_admin", "floor_manager"] as const;

export function canRecordServiceReport(role: string | null | undefined): boolean {
  return !!role && (SERVICE_REPORT_ROLES as readonly string[]).includes(role);
}

/** Floor managers upload visit reports but are not shown what a contract costs. */
export function hidesAmcAmounts(role: string | null | undefined): boolean {
  return role === "floor_manager";
}

/** Money fields blanked before an AMC row leaves the server for a role that must not see them. */
export function withoutAmounts<T extends object>(row: T): T {
  const out = { ...row } as Record<string, unknown>;
  for (const key of ["total_ordered_amount", "unit_cost_per_cycle"]) if (key in out) out[key] = null;
  return out as T;
}

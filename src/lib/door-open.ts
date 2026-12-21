/**
 * Opening a door from the CRM: who may, and which reasons are accepted.
 * The server route enforces this on every call; the UI uses the same rule only to decide what to show.
 */

/** Open doors at every location, entry, exit and conference doors alike. Every open still needs a reason and is logged. */
export const OPEN_ALL_LOCATIONS_ROLES = ["admin", "manager", "it_manager", "it_technician"] as const;

/** Open doors only at the locations an admin has ticked for them. */
export const OPEN_GRANTED_ROLES = ["floor_manager"] as const;

/** Who may read the log of door opens. */
export const DOOR_LOG_READ_ROLES = ["admin", "manager", "it_manager", "it_technician"] as const;

/** Who may decide which floor managers can open which locations. */
export const DOOR_GRANT_ROLES = ["admin"] as const;

export const DOOR_OPEN_REASONS = [
  { code: "visitor", label: "Visitor or guest arrived" },
  { code: "member_forgot", label: "Member forgot card or phone" },
  { code: "staff_locked_out", label: "Staff locked out" },
  { code: "delivery", label: "Delivery or vendor" },
  { code: "housekeeping", label: "Housekeeping or maintenance" },
  { code: "emergency", label: "Emergency" },
  { code: "other", label: "Other (write it below)" },
] as const;

export type DoorOpenReasonCode = (typeof DOOR_OPEN_REASONS)[number]["code"];

export const DOOR_OPEN_REASON_LABEL: Record<string, string> = Object.fromEntries(
  DOOR_OPEN_REASONS.map((r) => [r.code, r.label])
);

const has = (list: readonly string[], role: string | null | undefined) => !!role && list.includes(role);

export function opensAllLocations(role: string | null | undefined): boolean {
  return has(OPEN_ALL_LOCATIONS_ROLES, role);
}

export function isGrantedRole(role: string | null | undefined): boolean {
  return has(OPEN_GRANTED_ROLES, role);
}

/** Whether this person may open a door at the given location. `granted` is their ticked location ids. */
export function canOpenDoorAt(
  role: string | null | undefined,
  granted: readonly string[],
  locationId: string | null | undefined
): boolean {
  if (opensAllLocations(role)) return true;
  if (isGrantedRole(role)) return !!locationId && granted.includes(locationId);
  return false;
}

export function canReadDoorLog(role: string | null | undefined): boolean {
  return has(DOOR_LOG_READ_ROLES, role);
}

export function canManageDoorGrants(role: string | null | undefined): boolean {
  return has(DOOR_GRANT_ROLES, role);
}

/** The message to show when the reason is not good enough, or null when it is. */
export function reasonProblem(code: string | null | undefined, note: string | null | undefined): string | null {
  if (!code || !DOOR_OPEN_REASON_LABEL[code]) return "Choose why you are opening the door";
  if (code === "other" && (note ?? "").trim().length < 3) return "Write the reason when you choose Other";
  return null;
}

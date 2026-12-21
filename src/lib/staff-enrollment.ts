/**
 * Staff enrollment on door devices.
 *
 * An enrollment is one request per staff member with a target row per device.
 * "Push" creates the person on each device. A device that cannot be reached
 * stays 'failed' and is retried by the events cron; devices added later get
 * every live enrollment automatically. Per-device user state stays in
 * cosec_access_users, so there is no second copy of the credential status.
 */
import { recordEnrollmentEventFor } from "@/lib/enrollment-events";
import type { SupabaseClient } from "@supabase/supabase-js";
import { provisionUser, employeeCosecId, generatePin } from "@/lib/cosec";
import { deviceCaps, pinPlan } from "@/lib/device-capabilities";

/** Head-office roles that can run staff enrollment. */
export const STAFF_ENROLL_ROLES = ["admin", "manager", "office_admin", "it_manager", "it_technician"] as const;

/** Cron attempts before a device is left 'failed' for a person to look at. 24 x 5 min = 2 h. */
export const MAX_AUTO_ATTEMPTS = 24;

// ── Stage ─────────────────────────────────────────────────────────────────────

export type EnrollmentStage =
  | "not_pushed"   // saved, nothing sent to a device yet
  | "partial"      // pushed, but at least one device has not taken it
  | "on_devices"   // on every device, no credential recorded yet
  | "card_saved"   // a card is recorded on at least one device
  | "fingerprint"  // a fingerprint is recorded on at least one device
  | "verified"     // the person has been let through a door
  | "cancelled";

export const STAGE_LABELS: Record<EnrollmentStage, string> = {
  not_pushed: "Waiting to push",
  partial: "Pushing, some devices pending",
  on_devices: "On devices",
  card_saved: "Card saved",
  fingerprint: "Fingerprint enrolled",
  verified: "Verified",
  cancelled: "Cancelled",
};

export function deriveStage(input: {
  pushed_at: string | null;
  cancelled_at: string | null;
  targets: { state: string }[];
  accessStatuses: string[];
  /** True once a successful entry was logged for this person after the push. */
  verified?: boolean;
}): EnrollmentStage {
  if (input.cancelled_at) return "cancelled";
  if (!input.pushed_at) return "not_pushed";
  if (input.targets.length === 0 || input.targets.some((t) => t.state !== "done")) return "partial";
  if (input.verified) return "verified";
  const s = input.accessStatuses;
  if (s.some((x) => x === "biometric_enrolled" || x === "fully_enrolled")) return "fingerprint";
  if (s.some((x) => x === "card_enrolled")) return "card_saved";
  return "on_devices";
}

// ── Events ────────────────────────────────────────────────────────────────────

export async function logEnrollmentEvent(
  admin: SupabaseClient,
  enrollmentId: string,
  kind: string,
  detail: string | null,
  opts: { deviceId?: string | null; createdBy?: string | null } = {}
) {
  await admin.from("staff_enrollment_events").insert({
    enrollment_id: enrollmentId,
    device_id: opts.deviceId ?? null,
    kind,
    detail,
    created_by: opts.createdBy ?? null,
  });
}

// ── Push ──────────────────────────────────────────────────────────────────────

interface DeviceRow {
  id: string;
  label: string | null;
  device_ip: string;
  device_port: number;
  device_password: string;
  is_enabled: boolean;
  supports_biometric?: boolean | null;
  supports_card?: boolean | null;
  supports_pin?: boolean | null;
}

interface TargetRow {
  id: string;
  device_id: string;
  state: string;
  attempts: number;
  last_error: string | null;
  device: DeviceRow | DeviceRow[] | null;
}

const DEVICE_COLUMNS =
  "id, label, device_ip, device_port, device_password, is_enabled, supports_biometric, supports_card, supports_pin";

function one<T>(v: T | T[] | null): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

export interface PushResult {
  ok: boolean;
  error?: string;
  done: number;
  failed: { deviceId: string; label: string; error: string }[];
}

/**
 * Push every target that has not taken it yet (or only the given devices).
 * `manual` ignores the automatic attempt limit.
 */
export async function pushEnrollment(
  admin: SupabaseClient,
  enrollmentId: string,
  opts: { deviceIds?: string[]; manual: boolean; performedBy: string | null }
): Promise<PushResult> {
  const fail = (error: string): PushResult => ({ ok: false, error, done: 0, failed: [] });

  const { data: enr } = await admin
    .from("staff_enrollments")
    .select("id, employee_id, access_profile_id, valid_until, pushed_at, cancelled_at")
    .eq("id", enrollmentId)
    .maybeSingle();
  if (!enr) return fail("Enrollment not found");
  if (enr.cancelled_at) return fail("Enrollment was cancelled");

  const { data: emp } = await admin
    .from("employees")
    .select("id, full_name, cosec_ref_id, nfc_card_number, is_active, crm_user_id")
    .eq("id", enr.employee_id)
    .maybeSingle();
  if (!emp) return fail("Employee not found");
  if (!emp.is_active) return fail("Employee is inactive");
  if (!emp.cosec_ref_id) return fail("Employee has no device ref ID");

  // A staff member whose CRM login is inactive must not be created active on a new device.
  let crmInactive = false;
  if (emp.crm_user_id) {
    const { data: u } = await admin.from("users").select("is_active").eq("id", emp.crm_user_id).maybeSingle();
    crmInactive = !!u && u.is_active === false;
  }

  let userGroup: number | undefined;
  if (enr.access_profile_id) {
    const { data: prof } = await admin
      .from("employee_access_profiles")
      .select("cosec_user_group")
      .eq("id", enr.access_profile_id)
      .maybeSingle();
    if (prof) userGroup = prof.cosec_user_group;
  }

  const { data: targetData } = await admin
    .from("staff_enrollment_targets")
    .select(`id, device_id, state, attempts, last_error, device:cosec_devices(${DEVICE_COLUMNS})`)
    .eq("enrollment_id", enrollmentId);
  const allTargets = (targetData ?? []) as unknown as TargetRow[];

  const { data: existingRows } = await admin
    .from("cosec_access_users")
    .select("device_id, enrollment_status, access_pin")
    .eq("entity_id", emp.id)
    .eq("user_type", "employee")
    .neq("enrollment_status", "deleted");
  const existingByDevice = new Map((existingRows ?? []).map((r) => [r.device_id as string, r]));

  // One PIN per person, only when at least one of their doors has a keypad.
  const doors = allTargets.map((t) => one(t.device)).filter((d): d is DeviceRow => !!d);
  const plan = pinPlan(doors);
  const existingPin = (existingRows ?? []).map((r) => r.access_pin as string | null).find((p) => !!p) ?? null;
  const pin = plan.issuePin ? (existingPin ?? generatePin()) : undefined;

  const wanted = allTargets.filter(
    (t) =>
      t.state !== "done" &&
      (!opts.deviceIds || opts.deviceIds.includes(t.device_id)) &&
      (opts.manual || t.attempts < MAX_AUTO_ATTEMPTS)
  );

  if (!enr.pushed_at && wanted.length > 0) {
    await admin.from("staff_enrollments").update({ pushed_at: new Date().toISOString() }).eq("id", enrollmentId);
    await logEnrollmentEvent(admin, enrollmentId, "pushed", `Push requested for ${wanted.length} device(s)`, { createdBy: opts.performedBy });
  }

  const cosecUserId = employeeCosecId(emp.id);
  const outcomes = await Promise.all(
    wanted.map(async (t) => {
      const dev = one(t.device);
      const label = dev?.label ?? "device";
      const now = new Date().toISOString();
      try {
        if (!dev || !dev.is_enabled) throw new Error("Device is missing or disabled");
        const caps = deviceCaps(dev);
        const keypad = caps.pin && !!pin;

        await provisionUser(
          { ip: dev.device_ip, port: dev.device_port, password: dev.device_password },
          {
            cosecUserId,
            cosecRefId: emp.cosec_ref_id,
            name: emp.full_name.slice(0, 15),
            userActive: !crmInactive,
            validUntil: enr.valid_until ? new Date(enr.valid_until) : undefined,
            pin: keypad ? pin : undefined,
            // Finger enrollment at the device needs a keypad; at a keypad-less door it is started remotely (later release).
            selfEnrollmentEnable: caps.fingerprint && caps.pin,
            byPassFinger: true,
            card1: caps.card ? (emp.nfc_card_number ?? undefined) : undefined,
            userGroup,
          }
        );

        const prior = existingByDevice.get(t.device_id);
        const keepStatus =
          prior && ["card_enrolled", "biometric_enrolled", "fully_enrolled"].includes(prior.enrollment_status as string)
            ? (prior.enrollment_status as string)
            : null;
        const status = crmInactive
          ? "blocked"
          : (keepStatus ?? (caps.card && emp.nfc_card_number ? "card_enrolled" : "provisioned"));

        await admin.from("cosec_access_users").upsert(
          {
            device_id: t.device_id,
            cosec_user_id: cosecUserId,
            cosec_ref_id: emp.cosec_ref_id,
            user_type: "employee",
            entity_id: emp.id,
            enrollment_status: status,
            access_pin: keypad ? pin : null,
            nfc_card_number: caps.card ? (emp.nfc_card_number ?? null) : null,
            valid_until: enr.valid_until,
            access_profile_id: enr.access_profile_id,
            provisioned_at: now,
            card_enrolled_at: caps.card && emp.nfc_card_number ? now : null,
            ...(crmInactive ? { blocked_at: now, blocked_reason: "crm_user_inactive" } : {}),
            updated_at: now,
          },
          { onConflict: "device_id,cosec_user_id" }
        );

        await admin
          .from("staff_enrollment_targets")
          .update({ state: "done", attempts: t.attempts + 1, last_error: null, last_attempt_at: now, done_at: now })
          .eq("id", t.id);
        await logEnrollmentEvent(admin, enrollmentId, "device_done", `${label}: created on the device`, { deviceId: t.device_id });
        await recordEnrollmentEventFor(admin, { deviceId: t.device_id, cosecUserId, kind: "sent_to_door", detail: `Added to ${label}`, performedBy: opts.performedBy });
        return null;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Device error";
        await admin
          .from("staff_enrollment_targets")
          .update({ state: "failed", attempts: t.attempts + 1, last_error: message, last_attempt_at: now })
          .eq("id", t.id);
        // Log a failure once per distinct reason, so an overnight outage is one line, not 24.
        if (t.last_error !== message) {
          await logEnrollmentEvent(admin, enrollmentId, "device_failed", `${label}: ${message}`, { deviceId: t.device_id });
        }
        return { deviceId: t.device_id, label, error: message };
      }
    })
  );

  const failed = outcomes.filter((o): o is { deviceId: string; label: string; error: string } => !!o);
  return { ok: true, done: wanted.length - failed.length, failed };
}

// ── Cron: retry and backfill ──────────────────────────────────────────────────

/**
 * For every pushed, live enrollment: give any newly added enabled entry-point device in a
 * location the person is already enrolled at a pending target, then retry targets that have not
 * taken it. Other locations are never added automatically.
 */
export async function retryStaffEnrollments(
  admin: SupabaseClient
): Promise<{ backfilled: number; retried: number; stillFailing: number }> {
  const { data: enrs } = await admin
    .from("staff_enrollments")
    .select("id, created_at")
    .not("pushed_at", "is", null)
    .is("cancelled_at", null);
  const ids = (enrs ?? []).map((e) => e.id as string);
  if (ids.length === 0) return { backfilled: 0, retried: 0, stillFailing: 0 };

  const { data: allDevs } = await admin.from("cosec_devices").select("id, created_at, location_id, is_enabled, device_category");
  const devs = (allDevs ?? []).filter((d) => d.is_enabled === true && d.device_category === "entry_point");
  const locationOf = new Map((allDevs ?? []).map((d) => [d.id as string, d.location_id as string | null]));

  const { data: have } = await admin
    .from("staff_enrollment_targets")
    .select("enrollment_id, device_id, state")
    .in("enrollment_id", ids);
  const haveSet = new Set((have ?? []).map((t) => `${t.enrollment_id}:${t.device_id}`));
  // Locations each enrollment already covers. A new door is only picked up inside one of these:
  // enrollment is per location (a main and its child units), never a blanket across the sites.
  const coveredLocations = new Map<string, Set<string | null>>();
  for (const t of have ?? []) {
    const set = coveredLocations.get(t.enrollment_id as string) ?? new Set<string | null>();
    set.add(locationOf.get(t.device_id as string) ?? null);
    coveredLocations.set(t.enrollment_id as string, set);
  }

  const missing: { enrollment_id: string; device_id: string }[] = [];
  // Only doors added to the system after the enrollment was saved. A door that already existed
  // then and has no target was left unticked on purpose, and must not gain access later.
  for (const e of enrs ?? []) {
    const savedAt = Date.parse(e.created_at as string);
    for (const d of devs) {
      if (haveSet.has(`${e.id}:${d.id}`) || !(Date.parse(d.created_at as string) > savedAt)) continue;
      if (!d.location_id || !coveredLocations.get(e.id as string)?.has(d.location_id as string)) continue;
      missing.push({ enrollment_id: e.id as string, device_id: d.id as string });
    }
  }
  if (missing.length > 0) {
    await admin.from("staff_enrollment_targets").insert(missing.map((m) => ({ ...m, state: "pending" })));
    for (const m of missing) {
      await logEnrollmentEvent(admin, m.enrollment_id, "device_added", "New device picked up automatically", { deviceId: m.device_id });
    }
  }

  // Only enrollments with something still open: a device that has not taken it, or a new one.
  const open = new Set<string>(missing.map((m) => m.enrollment_id));
  for (const t of have ?? []) if (t.state !== "done") open.add(t.enrollment_id as string);

  let retried = 0;
  let stillFailing = 0;
  for (const id of open) {
    const res = await pushEnrollment(admin, id, { manual: false, performedBy: null });
    if (!res.ok) continue;
    retried += res.done + res.failed.length;
    stillFailing += res.failed.length;
  }
  return { backfilled: missing.length, retried, stillFailing };
}

// ── Skip a door ───────────────────────────────────────────────────────────────

/**
 * Stop waiting on a door that has not taken the person, so the enrollment can finish on the rest.
 * The target row is removed: the cron only adds targets for doors created after the enrollment was
 * saved, so a skipped door is not put back, and the person can still be added to it later from the
 * door's own page. A door that already has the person, or the only door, cannot be skipped.
 */
export async function skipEnrollmentDevice(
  admin: SupabaseClient,
  enrollmentId: string,
  deviceId: string,
  performedBy: string | null
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { data: targets } = await admin
    .from("staff_enrollment_targets")
    .select("id, device_id, state, device:cosec_devices(label)")
    .eq("enrollment_id", enrollmentId);
  const all = (targets ?? []) as unknown as { id: string; device_id: string; state: string; device: { label: string } | { label: string }[] | null }[];
  const target = all.find((t) => t.device_id === deviceId);
  if (!target) return { ok: false, status: 404, error: "That door is not part of this enrollment" };
  if (target.state === "done") return { ok: false, status: 422, error: "The person is already on that door" };
  if (!all.some((t) => t.device_id !== deviceId && t.state === "done")) {
    return { ok: false, status: 422, error: "Skip a door only once the person is on at least one other door" };
  }

  const { error } = await admin.from("staff_enrollment_targets").delete().eq("id", target.id);
  if (error) return { ok: false, status: 500, error: "Could not skip the door" };

  const label = (Array.isArray(target.device) ? target.device[0]?.label : target.device?.label) ?? "door";
  await logEnrollmentEvent(admin, enrollmentId, "device_skipped", `Skipped ${label}; add the person there later from the door page`, { deviceId, createdBy: performedBy });
  return { ok: true };
}

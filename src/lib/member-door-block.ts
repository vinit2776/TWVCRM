/**
 * Block a contract member on every door they still have access to.
 * Used by the Block button in the contract's Members & Access card.
 */

export interface MemberDoorAccess {
  /** cosec_access_users row id — what /api/cosec/block-user looks up */
  id: string;
  enrollment_status: string;
  device: { label: string } | null;
}

export interface MemberBlockResult {
  /** Doors the route accepted, including ones queued for later */
  blocked: number;
  /** Route messages for offline doors whose change is queued */
  queued: string[];
  failed: { label: string; error: string }[];
}

export function blockableDoors<T extends MemberDoorAccess>(access: T[]): T[] {
  return access.filter(a => a.enrollment_status !== "blocked" && a.enrollment_status !== "deleted");
}

export async function blockMemberDoors(
  access: MemberDoorAccess[],
  fetchImpl: typeof fetch = fetch
): Promise<MemberBlockResult> {
  const result: MemberBlockResult = { blocked: 0, queued: [], failed: [] };

  await Promise.all(blockableDoors(access).map(async door => {
    const label = door.device?.label ?? "Device";
    try {
      const res = await fetchImpl("/api/cosec/block-user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_user_id: door.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const error = typeof json.error === "string" ? json.error : "Failed to block";
        result.failed.push({ label, error });
        return;
      }
      result.blocked += 1;
      if (json.queued) result.queued.push(json.message);
    } catch {
      result.failed.push({ label, error: "Network error" });
    }
  }));

  return result;
}

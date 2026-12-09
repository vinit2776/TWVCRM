import type { SupabaseClient } from "@supabase/supabase-js";
import { customerLabel, notifyRoles } from "@/lib/exit-settlement-server";

/** Who is told when a contract ends with a deposit still held. */
export const RELEASE_NOTIFY_ROLES = ["admin", "manager"];

export type { PendingRelease, ReleaseStage } from "@/lib/deposit-release-queue-types";
import type { PendingRelease, ReleaseStage } from "@/lib/deposit-release-queue-types";

/** What a finished contract still holds: paid, less anything already refunded. */
export function heldDeposit(c: {
  deposit_payment_status: string | null;
  deposit_payment_amount: number | null;
  security_deposit_amount: number | null;
  deposit_refunded_amount: number | null;
}): number {
  if (c.deposit_payment_status !== "paid") return 0;
  return Math.max(Number(c.deposit_payment_amount ?? c.security_deposit_amount ?? 0) - Number(c.deposit_refunded_amount ?? 0), 0);
}

/**
 * Terminated or expired contracts whose deposit has not been released yet.
 * Done once a settlement is approved, paid or closed.
 */
export async function loadPendingReleases(admin: SupabaseClient): Promise<PendingRelease[]> {
  const { data: contracts, error } = await admin
    .from("contracts")
    .select(`id, contract_number, lead_id, status, end_date, terminated_at,
      deposit_payment_status, deposit_payment_amount, security_deposit_amount, deposit_refunded_amount,
      lead:leads!contracts_lead_id_fkey(first_name, last_name, company)`)
    .in("status", ["terminated", "expired"])
    .eq("deposit_payment_status", "paid");
  if (error) throw new Error(error.message);

  const open = (contracts ?? []).filter((c) => heldDeposit(c) > 0);
  if (open.length === 0) return [];
  const ids = open.map((c) => c.id as string);

  const [exits, settlements] = await Promise.all([
    admin.from("contract_exits").select("contract_id, status").in("contract_id", ids).in("status", ["in_notice", "completed"]),
    admin.from("exit_settlements").select("contract_id, status").in("contract_id", ids),
  ]);
  if (exits.error) throw new Error(exits.error.message);
  if (settlements.error) throw new Error(settlements.error.message);

  const settledBy = new Map<string, string[]>();
  for (const s of settlements.data ?? []) {
    const list = settledBy.get(s.contract_id as string) ?? [];
    list.push(s.status as string);
    settledBy.set(s.contract_id as string, list);
  }
  const hasExit = new Set((exits.data ?? []).map((e) => e.contract_id as string));

  const out: PendingRelease[] = [];
  for (const c of open) {
    const statuses = settledBy.get(c.id as string) ?? [];
    if (statuses.some((s) => ["approved", "paid", "closed"].includes(s))) continue;
    const stage: ReleaseStage = statuses.includes("pending_approval")
      ? "awaiting_approval"
      : statuses.includes("returned")
        ? "returned"
        : hasExit.has(c.id as string) ? "ready" : "not_started";
    out.push({
      contractId: c.id as string,
      contractNumber: (c.contract_number as string | null) ?? null,
      leadId: c.lead_id as string,
      customer: customerLabel(c.lead as unknown as { first_name: string | null; last_name: string | null; company: string | null } | null),
      status: c.status as "terminated" | "expired",
      endedOn: ((c.terminated_at as string | null) ?? (c.end_date as string | null)) ?? null,
      held: heldDeposit(c),
      stage,
    });
  }
  return out.sort((a, b) => (a.endedOn ?? "").localeCompare(b.endedOn ?? ""));
}

/** Tell admins and managers a finished contract still holds a deposit. Never throws. */
export async function notifyReleaseNeeded(
  admin: SupabaseClient,
  p: { contractId: string; contractNumber: string | null; customer: string; ended: "terminated" | "expired" }
): Promise<void> {
  try {
    const { data } = await admin
      .from("contracts")
      .select("deposit_payment_status, deposit_payment_amount, security_deposit_amount, deposit_refunded_amount")
      .eq("id", p.contractId)
      .maybeSingle();
    const held = data ? heldDeposit(data) : 0;
    if (held <= 0) return;
    await notifyRoles(admin, RELEASE_NOTIFY_ROLES, [], {
      title: `Deposit to release: ${p.customer}${p.contractNumber ? ` (${p.contractNumber})` : ""}`,
      body: `The contract ${p.ended === "expired" ? "expired" : "was terminated"} and ₹${held.toLocaleString("en-IN")} of deposit is still held. Open the contract and choose Release deposit.`,
      url: `/contracts/${p.contractId}`,
      contractId: p.contractId,
    });
  } catch (err) {
    console.error("[deposit-release] notify failed:", err instanceof Error ? err.message : err);
  }
}

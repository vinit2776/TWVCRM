/**
 * GET /api/payment-proofs/[kind]/[id]
 *
 * Opens a saved proof: a first payment, deposit, deposit part or top-up, a
 * deposit credit or exception, or an exit transfer. Signs a short-lived link and
 * redirects to it. An exit transfer file opens for whoever can see the settlement.
 * A usage charge photo is read and signed as the signed-in user, so it opens for
 * whoever the database already lets see it.
 */

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { canViewDepositReceipts } from "@/lib/deposit-receipt-access";
import { receiptStoragePath } from "@/lib/deposit-receipt-files";
import { SETTLEMENT_VIEW_ROLES } from "@/lib/exit-settlement";
import { PROOF_COLUMN, type PaymentProofKind } from "@/lib/payment-proof-files";

async function canViewSettlement(supabase: SupabaseClient, authId: string): Promise<boolean> {
  const { data } = await supabase.from("users").select("role").eq("auth_id", authId).single();
  return !!data && (SETTLEMENT_VIEW_ROLES as readonly string[]).includes(data.role);
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ kind: string; id: string }> }
) {
  const { kind, id } = await params;
  if (!Object.hasOwn(PROOF_COLUMN, kind)) return NextResponse.json({ error: "Unknown kind" }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const asUser = kind === "usage";
  const allowed = asUser
    || (kind === "transfer"
      ? await canViewSettlement(supabase, user.id)
      : await canViewDepositReceipts(supabase, user.id));
  if (!allowed) return NextResponse.json({ error: "Not authorised to view this proof" }, { status: 403 });

  const { table, column } = PROOF_COLUMN[kind as PaymentProofKind];
  const db = asUser ? supabase : createAdminClient();
  const { data: row } = await db.from(table).select(column).eq("id", id).maybeSingle();
  const path = receiptStoragePath((row as Record<string, string | null> | null)?.[column]);
  if (!path) return NextResponse.json({ error: "No payment proof uploaded" }, { status: 404 });

  const { data: signed, error } = await db.storage.from("crm-documents").createSignedUrl(path, 300);
  if (error || !signed?.signedUrl) {
    return NextResponse.json({ error: "Could not open the payment proof" }, { status: 500 });
  }

  return NextResponse.redirect(signed.signedUrl);
}

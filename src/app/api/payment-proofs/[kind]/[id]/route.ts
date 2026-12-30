/**
 * GET /api/payment-proofs/[kind]/[id]
 *
 * Opens the proof saved with one payment (first payment, deposit, deposit part
 * or top-up). Signs a short-lived link and redirects to it.
 */

import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { canViewDepositReceipts } from "@/lib/deposit-receipt-access";
import { receiptStoragePath } from "@/lib/deposit-receipt-files";
import { PROOF_COLUMN, type PaymentProofKind } from "@/lib/payment-proof-files";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ kind: string; id: string }> }
) {
  const { kind, id } = await params;
  if (!Object.hasOwn(PROOF_COLUMN, kind)) return NextResponse.json({ error: "Unknown kind" }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await canViewDepositReceipts(supabase, user.id))) {
    return NextResponse.json({ error: "Not authorised to view payment proofs" }, { status: 403 });
  }

  const { table, column } = PROOF_COLUMN[kind as PaymentProofKind];
  const admin = createAdminClient();
  const { data: row } = await admin.from(table).select(column).eq("id", id).maybeSingle();
  const path = receiptStoragePath((row as Record<string, string | null> | null)?.[column]);
  if (!path) return NextResponse.json({ error: "No payment proof uploaded" }, { status: 404 });

  const { data: signed, error } = await admin.storage.from("crm-documents").createSignedUrl(path, 300);
  if (error || !signed?.signedUrl) {
    return NextResponse.json({ error: "Could not open the payment proof" }, { status: 500 });
  }

  return NextResponse.redirect(signed.signedUrl);
}

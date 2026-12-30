/**
 * GET /api/deposit-receipts/[kind]/[id]
 *
 * Downloads the Tally receipt of one deposit, part or top-up. Signs a
 * short-lived link and redirects to it. Sends nothing to the customer.
 */

import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { canViewDepositReceipts } from "@/lib/deposit-receipt-access";
import { RECEIPT_COLUMN, receiptStoragePath, type DepositReceiptKind } from "@/lib/deposit-receipt-files";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ kind: string; id: string }> }
) {
  const { kind, id } = await params;
  if (!Object.hasOwn(RECEIPT_COLUMN, kind)) return NextResponse.json({ error: "Unknown kind" }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await canViewDepositReceipts(supabase, user.id))) {
    return NextResponse.json({ error: "Not authorised to view deposit receipts" }, { status: 403 });
  }

  const { table, column } = RECEIPT_COLUMN[kind as DepositReceiptKind];
  const admin = createAdminClient();
  const { data: row } = await admin.from(table).select(column).eq("id", id).maybeSingle();
  const path = receiptStoragePath((row as Record<string, string | null> | null)?.[column]);
  if (!path) return NextResponse.json({ error: "No receipt uploaded" }, { status: 404 });

  const ext = path.split(".").pop() || "pdf";
  const { data: signed, error } = await admin.storage
    .from("crm-documents")
    .createSignedUrl(path, 300, { download: `deposit-receipt-${id.slice(0, 8)}.${ext}` });
  if (error || !signed?.signedUrl) return NextResponse.json({ error: "Could not open the receipt" }, { status: 500 });

  return NextResponse.redirect(signed.signedUrl);
}

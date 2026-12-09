import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { normalizeUploadServer, UploadValidationError } from "@/lib/uploads/normalize-upload-server";
import { isSpendSchemaMissing } from "@/lib/task-spend";
import { loadSpendRows } from "@/lib/task-spend-server";
import { notSetUp, spendContext } from "@/lib/task-spend-access";

const BUCKET = "crm-documents";
const MAX_BYTES = 10 * 1024 * 1024;
const OFFICE_ROLES = ["admin", "manager", "office_admin", "accounts"];

type Params = { params: Promise<{ id: string }> };

async function findRow(issueId: string, prId: string | null) {
  const ctx = await spendContext(issueId);
  if ("error" in ctx) return { error: ctx.error };
  const admin = createAdminClient();
  const { rows, error } = await loadSpendRows(admin, issueId);
  if (isSpendSchemaMissing(error)) return { error: notSetUp() };
  if (error) return { error: NextResponse.json({ error: error.message }, { status: 500 }) };
  const row = rows.find((r) => r.id === prId);
  if (!row) return { error: NextResponse.json({ error: "Spend not found on this ticket" }, { status: 404 }) };
  const allowed = ctx.canRaise || OFFICE_ROLES.includes(ctx.dbUser.role) || row.requested_by === ctx.dbUser.id;
  if (!allowed) return { error: NextResponse.json({ error: "Access denied" }, { status: 403 }) };
  return { ...ctx, admin, row };
}

/** Opens the attached bill. */
export async function GET(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const found = await findRow(id, request.nextUrl.searchParams.get("pr_id"));
  if ("error" in found) return found.error;
  if (!found.row.spend_bill_path) return NextResponse.json({ error: "No bill attached" }, { status: 404 });
  const { data, error } = await found.admin.storage.from(BUCKET).createSignedUrl(found.row.spend_bill_path, 300);
  if (error || !data) return NextResponse.json({ error: "Could not open the bill" }, { status: 500 });
  return NextResponse.redirect(data.signedUrl);
}

export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const prId = form?.get("pr_id");
  if (!(file instanceof File) || typeof prId !== "string") {
    return NextResponse.json({ error: "Choose a file to attach" }, { status: 400 });
  }
  const found = await findRow(id, prId);
  if ("error" in found) return found.error;
  const { admin, supabase, dbUser, row } = found;
  // A bill already attached is only replaced by the office, so evidence cannot be swapped quietly.
  if (row.spend_bill_path && !OFFICE_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Ask accounts or a manager to replace the bill" }, { status: 403 });
  }

  let normalized;
  try {
    normalized = await normalizeUploadServer(file, { maxBytes: MAX_BYTES });
  } catch (err) {
    if (err instanceof UploadValidationError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }

  const path = `task-spend/${row.id}/${Date.now()}.${normalized.ext}`;
  const { error: uploadError } = await admin.storage
    .from(BUCKET).upload(path, normalized.buffer, { contentType: normalized.mimeType, upsert: false });
  if (uploadError) return NextResponse.json({ error: `Upload failed: ${uploadError.message}` }, { status: 500 });

  const { error } = await admin
    .from("purchase_requests")
    .update({ spend_bill_path: path, spend_bill_name: file.name.slice(0, 150) })
    .eq("id", row.id);
  if (error) {
    await admin.storage.from(BUCKET).remove([path]);
    if (isSpendSchemaMissing(error)) return notSetUp();
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  logAudit(supabase, {
    entityType: "purchase_request",
    entityId: row.id,
    action: "update",
    performedBy: dbUser.id,
    changes: { spend_bill_path: { old: row.spend_bill_path ?? null, new: path } },
  });

  return NextResponse.json({ ok: true }, { status: 201 });
}

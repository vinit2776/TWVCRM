import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import {
  REFERENCE_LIMITS, referenceKind, referenceProblem, referenceUploadFolder, referencesLocked,
} from "@/lib/case-invoice-references";

type Params = { params: Promise<{ id: string }> };

// The roles that raise case invoices, plus accounts, who send GST Direct ones.
const ALLOWED_ROLES = ["admin", "manager", "sales_rep", "office_admin", "accounts"];

const addSchema = z.object({ filePath: z.string().min(1), fileName: z.string().min(1).max(200) });

async function authorise() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return { error: NextResponse.json({ error: "Not authorized" }, { status: 403 }) };
  }
  return { supabase, dbUser, admin: await createAdminClient() };
}

async function load(admin: Awaited<ReturnType<typeof createAdminClient>>, caseId: string) {
  const [docs, statements] = await Promise.all([
    admin.from("reimbursement_supporting_documents")
      .select("id, file_path, file_name, file_mime_type, file_size, created_at")
      .eq("case_id", caseId)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true }),
    admin.from("billing_statements")
      .select("proforma_sent_at, gst_invoice_sent_at, voided_at")
      .eq("case_id", caseId)
      .eq("statement_type", "vo_case"),
  ]);
  if (docs.error || statements.error) throw new Error(docs.error?.message ?? statements.error?.message);
  return { docs: docs.data ?? [], locked: referencesLocked(statements.data ?? []) };
}

export async function GET(_request: NextRequest, { params }: Params) {
  const { id: caseId } = await params;
  const auth = await authorise();
  if (auth.error) return auth.error;

  const { docs, locked } = await load(auth.admin, caseId);
  const withLinks = await Promise.all(docs.map(async (d) => {
    const { data } = await auth.admin.storage.from("crm-documents").createSignedUrl(d.file_path, 3600);
    return { id: d.id, file_name: d.file_name, file_size: d.file_size, url: data?.signedUrl ?? null };
  }));
  return NextResponse.json({ data: withLinks, locked, limits: REFERENCE_LIMITS });
}

export async function POST(request: NextRequest, { params }: Params) {
  const { id: caseId } = await params;
  const auth = await authorise();
  if (auth.error) return auth.error;

  const parsed = addSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "filePath and fileName are required" }, { status: 400 });
  const { filePath, fileName } = parsed.data;
  if (!filePath.startsWith(referenceUploadFolder(caseId) + "/") || filePath.includes("..")) {
    return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
  }

  const { docs, locked } = await load(auth.admin, caseId);
  if (locked) {
    return NextResponse.json({ error: "The invoice has been sent, so its reference documents are fixed." }, { status: 409 });
  }

  const { data: blob, error: downloadError } = await auth.admin.storage.from("crm-documents").download(filePath);
  if (downloadError || !blob) {
    return NextResponse.json({ error: "The uploaded file could not be read. Upload it again." }, { status: 400 });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const problem = await referenceProblem(bytes, {
    count: docs.length,
    bytes: docs.reduce((n, d) => n + Number(d.file_size ?? 0), 0),
  });
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const { data: row, error } = await auth.admin
    .from("reimbursement_supporting_documents")
    .insert({
      case_id: caseId,
      file_path: filePath,
      file_name: fileName,
      file_mime_type: referenceKind(bytes)!.mime,
      file_size: bytes.length,
      sort_order: docs.length,
      uploaded_by: auth.dbUser.id,
    })
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  logAudit(auth.supabase, {
    entityType: "case", entityId: caseId, action: "update", performedBy: auth.dbUser.id,
    changes: { invoice_reference_added: { old: null, new: fileName } },
  });
  return NextResponse.json({ data: row }, { status: 201 });
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const { id: caseId } = await params;
  const auth = await authorise();
  if (auth.error) return auth.error;

  const documentId = z.string().uuid().safeParse(request.nextUrl.searchParams.get("document"));
  if (!documentId.success) return NextResponse.json({ error: "document is required" }, { status: 400 });

  const { docs, locked } = await load(auth.admin, caseId);
  if (locked) {
    return NextResponse.json({ error: "The invoice has been sent, so its reference documents are fixed." }, { status: 409 });
  }
  const doc = docs.find((d) => d.id === documentId.data);
  if (!doc) return NextResponse.json({ error: "Document not found" }, { status: 404 });

  // The stored file is kept; only its attachment to the invoice is removed.
  const { error } = await auth.admin.from("reimbursement_supporting_documents").delete().eq("id", doc.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  logAudit(auth.supabase, {
    entityType: "case", entityId: caseId, action: "update", performedBy: auth.dbUser.id,
    changes: { invoice_reference_removed: { old: doc.file_name, new: null } },
  });
  return NextResponse.json({ ok: true });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { CONTRACT_PAPERWORK_ROLES } from "@/lib/contract-proposal-roles";
import { denyUnlessRole } from "@/lib/contract-proposal-roles-server";

type Params = { params: Promise<{ id: string }> };

// GET — list all KYC documents for a contract
export async function GET(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("contract_documents")
    .select("*, document:documents!contract_documents_document_id_fkey(id, title, file_name, file_path, mime_type, size_bytes), reviewer:users!contract_documents_reviewed_by_fkey(id, full_name, email), deferrer:users!contract_documents_deferred_by_fkey(id, full_name)")
    .eq("contract_id", id)
    .order("is_required", { ascending: false })
    .order("created_at");

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data: data || [] });
}

// POST — register a pre-uploaded document for a KYC slot
// Accepts JSON: { document_id, filePath, fileName, mimeType, sizeBytes }
export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_PAPERWORK_ROLES, "You do not have permission to upload KYC documents");
  if (denied) return denied;

  const adminSupabase = await createAdminClient();
  const body = await request.json();
  const { document_id: documentId, filePath, fileName, mimeType, sizeBytes } = body;

  if (!documentId || !filePath || !fileName) {
    return NextResponse.json({ error: "document_id, filePath and fileName are required" }, { status: 400 });
  }

  // Validate document slot exists
  const { data: docSlot } = await supabase
    .from("contract_documents")
    .select("id, document_type, label, status")
    .eq("id", documentId)
    .eq("contract_id", id)
    .single();

  if (!docSlot) return NextResponse.json({ error: "Document slot not found" }, { status: 404 });

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();

  // Create document record (file already in storage via signed upload URL)
  const { data: doc, error: docError } = await adminSupabase
    .from("documents")
    .insert({
      title: docSlot.label,
      file_name: fileName,
      file_path: filePath,
      mime_type: mimeType || "application/octet-stream",
      size_bytes: sizeBytes || 0,
      category: "contract_kyc",
      uploaded_by: dbUser?.id,
    })
    .select("id")
    .single();

  if (docError) return NextResponse.json({ error: docError.message }, { status: 500 });

  // Link document to slot and update status
  const { data: updated, error: linkError } = await adminSupabase
    .from("contract_documents")
    .update({ document_id: doc.id, status: "uploaded", updated_at: new Date().toISOString() })
    .eq("id", documentId)
    .select("*")
    .single();

  if (linkError) return NextResponse.json({ error: linkError.message }, { status: 500 });

  if (dbUser?.id) {
    logAudit(adminSupabase, {
      entityType: "contract",
      entityId: id,
      action: "update",
      performedBy: dbUser.id,
      changes: { kyc_document_uploaded: { old: null, new: docSlot.label } },
    });
  }

  return NextResponse.json({ data: updated });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { normalizeUploadServer, UploadValidationError } from "@/lib/uploads/normalize-upload-server";
import { advanceCaseStage } from "@/lib/case-status-events";
import { syncComplianceWithDocuments } from "@/lib/case-compliance-sync";
import { mayUploadToSlot } from "@/lib/case-document-versions";

/**
 * GET: List all document slots for a case
 * POST: Upload a document to a specific slot (via Supabase Storage)
 */

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabase
    .from("case_documents")
    .select("*, document:documents(id, file_name, file_path, mime_type, size_bytes, version), reviewer:users!case_documents_reviewed_by_fkey(id, full_name)")
    .eq("case_id", id)
    .order("is_required", { ascending: false })
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ data });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: caseId } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const adminSupabase = await createAdminClient();

  const formData = await request.formData();
  const file = formData.get("file") as File | null;
  const documentId = formData.get("document_id") as string;

  if (!file || !documentId) {
    return NextResponse.json(
      { error: "File and document_id are required" },
      { status: 400 }
    );
  }

  // Verify the case document slot exists
  const { data: docSlot, error: slotError } = await adminSupabase
    .from("case_documents")
    .select("id, document_type, case_id, status, document_id")
    .eq("id", documentId)
    .eq("case_id", caseId)
    .single();

  if (slotError || !docSlot) {
    return NextResponse.json(
      { error: "Document slot not found" },
      { status: 404 }
    );
  }

  const { data: dbUser } = await adminSupabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();
  if (!mayUploadToSlot(docSlot.status, dbUser?.role)) {
    return NextResponse.json({ error: "This document is already approved. Replacing it needs someone who can approve documents." }, { status: 403 });
  }

  // The file being replaced is kept and linked, so it stays viewable.
  let previous: { id: string; version: number | null; file_name: string } | null = null;
  if (docSlot.document_id) {
    const { data, error: previousError } = await adminSupabase
      .from("documents")
      .select("id, version, file_name")
      .eq("id", docSlot.document_id)
      .maybeSingle();
    // Carrying on without it would silently break the history.
    if (previousError) {
      return NextResponse.json({ error: "Could not read the current file: " + previousError.message }, { status: 500 });
    }
    previous = data;
  }

  // Normalize (images → JPEG Q82 @ 2048px, PDF pass-through, 50MB hard cap).
  let normalized;
  try {
    normalized = await normalizeUploadServer(file);
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }

  // Upload file to Supabase Storage
  const storagePath = `case-documents/${caseId}/${docSlot.document_type}/${Date.now()}.${normalized.ext}`;

  const { error: uploadError } = await adminSupabase.storage
    .from("crm-documents")
    .upload(storagePath, normalized.buffer, {
      contentType: normalized.mimeType,
      upsert: true,
    });

  if (uploadError) {
    return NextResponse.json(
      { error: "File upload failed: " + uploadError.message },
      { status: 500 }
    );
  }

  // Create a document record

  const { data: docRecord, error: docError } = await adminSupabase
    .from("documents")
    .insert({
      title: file.name,
      file_name: file.name,
      file_path: storagePath,
      mime_type: normalized.mimeType,
      size_bytes: normalized.finalBytes,
      category: "case_document",
      uploaded_by: dbUser?.id,
      parent_document_id: previous?.id ?? null,
      version: previous ? (previous.version ?? 1) + 1 : 1,
    })
    .select("id")
    .single();

  if (docError) {
    return NextResponse.json(
      { error: "Failed to create document record: " + docError.message },
      { status: 500 }
    );
  }

  // Link the document to the case document slot and update status
  const { data: updatedSlot, error: linkError } = await adminSupabase
    .from("case_documents")
    .update({
      document_id: docRecord?.id,
      status: "uploaded",
      // The earlier decision was about the earlier file.
      reviewed_by: null,
      reviewed_at: null,
      rejection_reason: null,
    })
    .eq("id", documentId)
    .select("*")
    .single();

  if (linkError) {
    return NextResponse.json(
      { error: "Failed to link document: " + linkError.message },
      { status: 500 }
    );
  }

  if (previous) {
    await adminSupabase
      .from("documents")
      .update({ description: `Replaced on ${new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}. It was ${docSlot.status} at the time.` })
      .eq("id", previous.id);
  }

  // Check if all required documents are now uploaded — auto-transition
  const { data: allDocs } = await adminSupabase
    .from("case_documents")
    .select("is_required, status")
    .eq("case_id", caseId);

  const allRequiredUploaded = (allDocs || [])
    .filter((d) => d.is_required)
    .every((d) => d.status !== "pending");

  if (allRequiredUploaded) {
    // Check if case is in docs_requested status — auto-advance
    const { data: currentCase } = await adminSupabase
      .from("cases")
      .select("status")
      .eq("id", caseId)
      .single();

    // Previously gated on status === "docs_requested", a state the derived
    // pipeline no longer produces — which is why 38 cases held documents
    // while still showing "Intake Received". advanceCaseStage is forward-only,
    // so this cannot pull a case back from a later stage.
    void currentCase;
    await advanceCaseStage(adminSupabase, caseId, "docs_received");
  }

  // Audit log
  if (dbUser?.id) {
    logAudit(adminSupabase, {
      entityType: "case_document",
      entityId: documentId,
      action: "update",
      performedBy: dbUser.id,
      changes: {
        status: { old: docSlot.status, new: "uploaded" },
        file: { old: previous?.file_name ?? null, new: file.name },
      },
    });
  }

  // A replaced file is no longer the approved one, so its checks reopen.
  if (dbUser?.id) await syncComplianceWithDocuments(adminSupabase, caseId, dbUser.id);

  return NextResponse.json({ data: updatedSlot }, { status: 201 });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { normalizeUploadServer, UploadValidationError } from "@/lib/uploads/normalize-upload-server";
import { advanceCaseStage } from "@/lib/case-status-events";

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
    .select("*, document:documents(id, file_name, file_path, mime_type, size_bytes), reviewer:users!case_documents_reviewed_by_fkey(id, full_name)")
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
  let legacyFile: File | null = null;

  // Two upload shapes:
  //  - JSON (current): the browser already put the file in storage via a
  //    signed upload URL (bypasses Vercel's 4.5MB request body limit) and
  //    sends only metadata here.
  //  - multipart (legacy): small files posted straight to this route.
  let documentId: string;
  let fileName: string;
  let storagePath: string;
  let storedMime: string;
  let storedBytes: number;

  const isJson = (request.headers.get("content-type") || "").includes("application/json");
  if (isJson) {
    const body = await request.json().catch(() => null);
    documentId = body?.document_id;
    fileName = body?.fileName;
    storagePath = body?.filePath;
    storedMime = body?.mimeType || "application/octet-stream";
    storedBytes = Number(body?.sizeBytes) || 0;
    if (!documentId || !fileName || !storagePath) {
      return NextResponse.json(
        { error: "document_id, fileName and filePath are required" },
        { status: 400 }
      );
    }
    // The path must live under this case so a caller can't link another
    // case's (or an unrelated) storage object to this slot.
    if (!storagePath.startsWith(`case-documents/${caseId}/`) || storagePath.includes("..")) {
      return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
    }
  } else {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    documentId = formData.get("document_id") as string;
    if (!file || !documentId) {
      return NextResponse.json(
        { error: "File and document_id are required" },
        { status: 400 }
      );
    }
    fileName = file.name;
    storagePath = "";
    storedMime = "";
    storedBytes = 0;
    legacyFile = file;
  }

  // Verify the case document slot exists
  const { data: docSlot, error: slotError } = await adminSupabase
    .from("case_documents")
    .select("id, document_type, case_id")
    .eq("id", documentId)
    .eq("case_id", caseId)
    .single();

  if (slotError || !docSlot) {
    return NextResponse.json(
      { error: "Document slot not found" },
      { status: 404 }
    );
  }

  if (legacyFile) {
    // Normalize (images → JPEG Q82 @ 2048px, PDF pass-through, 50MB hard cap).
    let normalized;
    try {
      normalized = await normalizeUploadServer(legacyFile);
    } catch (err) {
      if (err instanceof UploadValidationError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      throw err;
    }

    storagePath = `case-documents/${caseId}/${docSlot.document_type}/${Date.now()}.${normalized.ext}`;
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
    storedMime = normalized.mimeType;
    storedBytes = normalized.finalBytes;
  }

  // Create a document record
  const { data: dbUser } = await adminSupabase
    .from("users")
    .select("id")
    .eq("auth_id", user.id)
    .single();

  const { data: docRecord, error: docError } = await adminSupabase
    .from("documents")
    .insert({
      title: fileName,
      file_name: fileName,
      file_path: storagePath,
      mime_type: storedMime,
      size_bytes: storedBytes,
      category: "case_document",
      uploaded_by: dbUser?.id,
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
        status: { old: "pending", new: "uploaded" },
        file: { old: null, new: fileName },
      },
    });
  }

  return NextResponse.json({ data: updatedSlot }, { status: 201 });
}

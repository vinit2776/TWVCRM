import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { documentVersionChain } from "@/lib/case-document-versions";

/** GET: every file this requirement has held, newest first, each viewable. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; docId: string }> }
) {
  const { id: caseId, docId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = await createAdminClient();
  const { data: slot } = await admin
    .from("case_documents")
    .select("document_id")
    .eq("id", docId)
    .eq("case_id", caseId)
    .single();
  if (!slot) return NextResponse.json({ error: "Document not found" }, { status: 404 });
  if (!slot.document_id) return NextResponse.json({ data: [] });

  const chain = await documentVersionChain(slot.document_id as string, async (id) => {
    const { data } = await admin
      .from("documents")
      .select("id, parent_document_id, version, file_name, file_path, mime_type, description, created_at, uploader:users!documents_uploaded_by_fkey(full_name)")
      .eq("id", id)
      .maybeSingle();
    return data;
  });

  const versions = await Promise.all(
    chain.map(async (doc, index) => {
      const { data: signed } = await admin.storage.from("crm-documents").createSignedUrl(doc.file_path as string, 3600);
      const uploader = doc.uploader as unknown as { full_name?: string } | null;
      return {
        id: doc.id,
        version: doc.version ?? 1,
        current: index === 0,
        file_name: doc.file_name,
        uploaded_at: doc.created_at,
        uploaded_by: uploader?.full_name ?? null,
        note: index === 0 ? null : doc.description,
        url: signed?.signedUrl ?? null,
      };
    })
  );
  return NextResponse.json({ data: versions });
}

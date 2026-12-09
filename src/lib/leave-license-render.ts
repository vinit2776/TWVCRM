import type { SupabaseClient } from "@supabase/supabase-js";
import { generateLeaveLicensePdf, type LeaveLicenseVariables } from "@/lib/leave-license-generator";
import { prependCertificate } from "@/lib/estamp-certificate";

/**
 * The one way to turn an agreement's variables into the file that is stored,
 * shown, emailed or signed: the drawn agreement, with the e-stamp certificate in
 * front when the case prints on an e-stamp and one has been uploaded.
 */
export async function renderLeaveLicensePdf(
  admin: SupabaseClient,
  variables: unknown,
  options?: { applyCompanyStamp?: boolean; stampRef?: string },
): Promise<Buffer> {
  const drawn = Buffer.from(
    generateLeaveLicensePdf(variables as LeaveLicenseVariables, options).output("arraybuffer"),
  );
  const v = (variables ?? {}) as { print_format?: string; estamp_certificate_document_id?: string };
  if (v.print_format !== "estamp" || !v.estamp_certificate_document_id) return drawn;

  // Leaving the certificate out silently would produce an unstamped agreement that looks complete.
  const { data: doc, error } = await admin
    .from("documents")
    .select("file_path")
    .eq("id", v.estamp_certificate_document_id)
    .single();
  if (error || !doc?.file_path) throw new Error("The e-stamp certificate on this agreement could not be found. Upload it again.");
  const { data: file, error: downloadError } = await admin.storage.from("crm-documents").download(doc.file_path);
  if (downloadError || !file) throw new Error("The e-stamp certificate could not be read. Upload it again.");

  return Buffer.from(await prependCertificate(drawn, new Uint8Array(await file.arrayBuffer())));
}

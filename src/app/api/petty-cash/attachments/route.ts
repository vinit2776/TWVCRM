import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { getSlipSettings } from "@/lib/petty-cash-slips-server";
import { canApproveSpend, canEditLines, canHandleCash, type PcSlipStatus } from "@/lib/petty-cash-slips";
import { normalizeUploadServer, UploadValidationError } from "@/lib/uploads/normalize-upload-server";
import {
  PC_ATTACHMENT_KINDS,
  PC_ATTACHMENT_MAX_BYTES,
  PC_ATTACHMENT_MAX_FILES,
  PC_IMAGE_MAX_DIMENSION,
  PC_IMAGE_QUALITY,
  safeFileName,
} from "@/lib/petty-cash-attachments";

const BUCKET = "crm-documents";
const SIGNED_URL_SECONDS = 3600;

const targetSchema = z.object({ slip_line_id: z.string().uuid() });

/** The slip line a file hangs on, with who holds the slip. */
async function slipLine(id: string) {
  const { data } = await createAdminClient().from("petty_cash_slip_lines")
    .select("id, status, amount, slip:petty_cash_slips!petty_cash_slip_lines_slip_id_fkey(id, person_id, status, kind)")
    .eq("id", id).maybeSingle();
  if (!data) return null;
  const slip = (Array.isArray(data.slip) ? data.slip[0] : data.slip) as { id: string; person_id: string | null; status: PcSlipStatus; kind: string };
  return { status: data.status as string, amount: Number(data.amount), slip };
}

async function currentUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return { error: NextResponse.json({ error: "User not found" }, { status: 403 }) } as const;
  return { supabase, dbUser } as const;
}

/**
 * GET /api/petty-cash/attachments?slip_line_id=…
 * Lists the files on one slip line with short-lived signed links.
 * Accounts and admin see any; everyone else only lines on their own slips.
 */
export async function GET(request: NextRequest) {
  const ctx = await currentUser();
  if ("error" in ctx) return ctx.error;
  const { supabase, dbUser } = ctx;

  const parsed = targetSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const { slip_line_id } = parsed.data;

  const line = await slipLine(slip_line_id);
  // A manager reads the bill of a spend they may have to approve.
  const approver = !!line && canApproveSpend(dbUser.role) && line.amount > (await getSlipSettings(createAdminClient())).approvalAbove;
  if (!line || !(approver || canHandleCash(dbUser.role) || line.slip.person_id === dbUser.id)) {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }

  const { data, error } = await supabase
    .from("petty_cash_attachments")
    .select("id, kind, file_name, mime_type, size_bytes, uploaded_by, created_at, storage_path, uploader:users!petty_cash_attachments_uploaded_by_fkey(full_name)")
    .eq("slip_line_id", slip_line_id)
    .order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const admin = createAdminClient();
  const files = await Promise.all((data ?? []).map(async (a) => {
    const { data: signed } = await admin.storage.from(BUCKET).createSignedUrl(a.storage_path, SIGNED_URL_SECONDS);
    const uploader = Array.isArray(a.uploader) ? a.uploader[0] : a.uploader;
    return {
      id: a.id, kind: a.kind, file_name: a.file_name, mime_type: a.mime_type, size_bytes: a.size_bytes,
      uploaded_by: a.uploaded_by, uploaded_by_name: uploader?.full_name ?? null, created_at: a.created_at,
      url: signed?.signedUrl ?? null,
    };
  }));
  return NextResponse.json({ data: files });
}

/**
 * POST /api/petty-cash/attachments (multipart: file, kind, slip_line_id)
 * Optional bills / proof of payment. Never required by any approval step.
 */
export async function POST(request: NextRequest) {
  const ctx = await currentUser();
  if ("error" in ctx) return ctx.error;
  const { supabase, dbUser } = ctx;

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "No file provided" }, { status: 400 });

  const target = targetSchema.safeParse({ slip_line_id: (form.get("slip_line_id") as string) || undefined });
  if (!target.success) return NextResponse.json({ error: target.error.issues[0].message }, { status: 400 });
  const { slip_line_id } = target.data;

  const kind = z.enum(PC_ATTACHMENT_KINDS).safeParse((form.get("kind") as string) || "receipt");
  if (!kind.success) return NextResponse.json({ error: "Invalid kind" }, { status: 400 });

  const line = await slipLine(slip_line_id);
  if (!line) return NextResponse.json({ error: "Line not found" }, { status: 404 });
  // A direct spend from the box is finished the moment it is entered, but its bill may follow.
  const isBoxBill = line.slip.kind === "box" && canHandleCash(dbUser.role) && !["cancelled", "rejected"].includes(line.slip.status);
  const allowed = isBoxBill ? { ok: true as const } : canEditLines(dbUser.role, dbUser.id, line.slip);
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 403 });
  if (line.status === "sent_back") {
    return NextResponse.json({ error: "A rejected line is kept as it was. Use it again, then add to the copy." }, { status: 409 });
  }
  const slipId = line.slip.id;

  const admin = createAdminClient();
  const { count } = await admin.from("petty_cash_attachments")
    .select("id", { count: "exact", head: true }).eq("slip_line_id", slip_line_id);
  if ((count ?? 0) >= PC_ATTACHMENT_MAX_FILES) {
    return NextResponse.json({ error: `You can attach up to ${PC_ATTACHMENT_MAX_FILES} files. Remove one first.` }, { status: 400 });
  }

  let normalized;
  try {
    normalized = await normalizeUploadServer(file, { maxBytes: PC_ATTACHMENT_MAX_BYTES });
  } catch (err) {
    if (err instanceof UploadValidationError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }

  // Stored at bill-reading size whatever the browser sent. PDFs are kept as they are.
  if (normalized.mimeType === "image/jpeg") {
    const sharp = (await import("sharp")).default;
    const smaller = await sharp(normalized.buffer)
      .resize({ width: PC_IMAGE_MAX_DIMENSION, height: PC_IMAGE_MAX_DIMENSION, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: PC_IMAGE_QUALITY, mozjpeg: true })
      .toBuffer();
    normalized = { ...normalized, buffer: smaller, finalBytes: smaller.length };
  }

  const base = safeFileName(file.name).replace(/\.[^.]*$/, "");
  const path = `petty-cash/slip-line/${slip_line_id}/${Date.now()}-${base}.${normalized.ext}`;

  const { error: uploadError } = await admin.storage
    .from(BUCKET)
    .upload(path, normalized.buffer, { contentType: normalized.mimeType, upsert: false });
  if (uploadError) return NextResponse.json({ error: `Upload failed: ${uploadError.message}` }, { status: 500 });

  const { data: row, error } = await admin
    .from("petty_cash_attachments")
    .insert({
      slip_line_id,
      kind: kind.data,
      storage_path: path,
      file_name: `${base}.${normalized.ext}`,
      mime_type: normalized.mimeType,
      size_bytes: normalized.finalBytes,
      uploaded_by: dbUser.id,
    })
    .select("id, kind, file_name, mime_type, size_bytes, created_at")
    .single();
  if (error) {
    await admin.storage.from(BUCKET).remove([path]); // don't leave an orphan file behind
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // A spend entered without a bill now has one.
  if (isBoxBill) await admin.from("petty_cash_slip_lines").update({ kind: "bill", no_bill_reason: null }).eq("id", slip_line_id);

  logAudit(supabase, {
    entityType: "pc_slip",
    entityId: slipId,
    action: "update",
    performedBy: dbUser.id,
    changes: { attachment_added: { old: null, new: row.file_name } },
  });

  return NextResponse.json({ data: row }, { status: 201 });
}


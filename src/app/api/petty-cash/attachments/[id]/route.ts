import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { canRemoveAttachment } from "@/lib/petty-cash-attachments";

type Params = { params: Promise<{ id: string }> };

/**
 * DELETE /api/petty-cash/attachments/[id]
 * Accounts/admin any time; the uploader until the line is sent to Accounts.
 * Only files on cash-slip lines: proofs from the closed cash books are kept as they are.
 */
export async function DELETE(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { data: att } = await supabase
    .from("petty_cash_attachments")
    .select("id, slip_line_id, storage_path, file_name, uploaded_by")
    .eq("id", id).single();
  if (!att?.slip_line_id) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const { data: line } = await createAdminClient().from("petty_cash_slip_lines").select("slip_id, status").eq("id", att.slip_line_id).single();
  if (line?.status === "sent_back") {
    return NextResponse.json({ error: "A rejected line is kept as it was, with its files." }, { status: 409 });
  }
  const locked = line?.status === "sent" || line?.status === "accepted";

  if (!canRemoveAttachment(dbUser.role, dbUser.id, att, locked)) {
    return NextResponse.json({
      error: locked ? "This line has been sent to Accounts. Ask them to remove the file." : "You can only remove files you added.",
    }, { status: 403 });
  }

  const admin = createAdminClient();
  const { error } = await admin.from("petty_cash_attachments").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // A line used again shares the file with the rejected one, so it goes only with its last record.
  const { count } = await admin.from("petty_cash_attachments")
    .select("id", { count: "exact", head: true }).eq("storage_path", att.storage_path);
  if (count === 0) await admin.storage.from("crm-documents").remove([att.storage_path]);

  logAudit(supabase, {
    entityType: "pc_slip",
    entityId: line?.slip_id ?? att.slip_line_id,
    action: "update",
    performedBy: dbUser.id,
    changes: { attachment_removed: { old: att.file_name, new: null } },
  });

  return NextResponse.json({ success: true });
}

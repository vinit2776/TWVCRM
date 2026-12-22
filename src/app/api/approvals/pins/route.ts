import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { REQUEST_KINDS } from "@/lib/my-requests";

/**
 * POST   /api/approvals/pins  { kind, item_id, note? }  pin an item so it won't lapse
 * DELETE /api/approvals/pins  { kind, item_id }         take the pin off
 *
 * Who may: an admin or manager on any item, otherwise only the person who
 * asked for it. Pins change nothing on the request itself; expiry (not yet
 * switched on) simply skips pinned items.
 */

/** kind → where the item lives and who asked for it. Null requester: nobody asked (admin/manager only). */
const PIN_TABLES: Record<string, { table: string; requester: string | null }> = {
  ...Object.fromEntries(REQUEST_KINDS.map((k) => [k.kind, { table: k.table, requester: k.requester }])),
  task_spend: { table: "purchase_requests", requester: "requested_by" },
  leave: { table: "employee_leave_requests", requester: null },
  rent_payment: { table: "lease_payments", requester: null },
};

const bodySchema = z.object({
  kind: z.string().refine((k) => Object.hasOwn(PIN_TABLES, k), "This kind of approval can't be pinned"),
  item_id: z.string().uuid(),
  note: z.string().trim().max(300).optional(),
});

async function authorise(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return { error: NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 }) };
  const { kind, item_id } = parsed.data;

  const admin = createAdminClient();
  const spec = PIN_TABLES[kind];
  const cols = ["id", ...(spec.requester ? [spec.requester] : []), ...(kind === "approval_request" ? ["approval_type"] : [])].join(", ");
  const { data: row, error } = await admin.from(spec.table).select(cols).eq("id", item_id).maybeSingle();
  if (error) return { error: NextResponse.json({ error: "Could not check this request" }, { status: 500 }) };
  if (!row) return { error: NextResponse.json({ error: "Request not found" }, { status: 404 }) };
  const r = row as unknown as Record<string, unknown>;

  if (kind === "approval_request" && (r.approval_type === "comp_request" || r.approval_type === "voucher_replacement")) {
    return { error: NextResponse.json({ error: "This request already lapses in 24 hours on its own, so it can't be pinned" }, { status: 400 }) };
  }

  const approver = dbUser.role === "admin" || dbUser.role === "manager";
  const requester = spec.requester ? r[spec.requester] === dbUser.id : false;
  if (!approver && !requester) {
    return { error: NextResponse.json({ error: "Only the person who asked, a manager or an admin can pin this" }, { status: 403 }) };
  }
  return { admin, userId: dbUser.id as string, body: parsed.data };
}

export async function POST(req: NextRequest) {
  const auth = await authorise(req);
  if ("error" in auth) return auth.error;
  const { admin, userId, body } = auth;

  const { data, error } = await admin
    .from("approval_pins")
    .upsert({ kind: body.kind, item_id: body.item_id, pinned_by: userId, note: body.note || null }, { onConflict: "kind,item_id" })
    .select("id")
    .single();
  if (error) {
    console.error("[approval-pins] pin failed", error.message);
    return NextResponse.json({ error: "Could not pin this request" }, { status: 500 });
  }

  void logAudit(admin, {
    entityType: "approval_pin",
    entityId: body.item_id,
    action: "approval_pinned",
    performedBy: userId,
    changes: { kind: { old: null, new: body.kind }, note: { old: null, new: body.note || null } },
  });
  return NextResponse.json({ data: { id: data.id } });
}

export async function DELETE(req: NextRequest) {
  const auth = await authorise(req);
  if ("error" in auth) return auth.error;
  const { admin, userId, body } = auth;

  const { data, error } = await admin
    .from("approval_pins")
    .delete()
    .eq("kind", body.kind)
    .eq("item_id", body.item_id)
    .select("id, note, pinned_by");
  if (error) {
    console.error("[approval-pins] unpin failed", error.message);
    return NextResponse.json({ error: "Could not unpin this request" }, { status: 500 });
  }
  if (!data?.length) return NextResponse.json({ error: "This request is not pinned" }, { status: 404 });

  void logAudit(admin, {
    entityType: "approval_pin",
    entityId: body.item_id,
    action: "approval_unpinned",
    performedBy: userId,
    changes: { kind: { old: body.kind, new: null }, pinned_by: { old: data[0].pinned_by, new: null }, note: { old: data[0].note, new: null } },
  });
  return NextResponse.json({ data: { ok: true } });
}

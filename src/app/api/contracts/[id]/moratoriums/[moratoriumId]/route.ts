import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";
import { createNotification } from "@/lib/in-app-notifications";

const ActionSchema = z.object({
  action: z.enum(["approve", "reject"]),
  authorization_note: z.string().optional(),
});

// PATCH /api/contracts/[id]/moratoriums/[moratoriumId] — approve or reject
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; moratoriumId: string }> }
) {
  const { id: contractId, moratoriumId } = await params;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();

  // Resolve auth user → internal users.id and check role
  const { data: profile } = await admin
    .from("users")
    .select("id, role, full_name")
    .eq("auth_id", user.id)
    .single();

  if (!profile || !["admin", "manager"].includes(profile.role)) {
    return NextResponse.json(
      { error: "Only admin or manager can approve or reject moratoriums" },
      { status: 403 }
    );
  }

  const body = await req.json();
  const parsed = ActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  }
  const { action, authorization_note } = parsed.data;

  // Load the moratorium
  const { data: moratorium } = await admin
    .from("contract_billing_moratoriums")
    .select("*")
    .eq("id", moratoriumId)
    .eq("contract_id", contractId)
    .single();

  if (!moratorium) {
    return NextResponse.json({ error: "Moratorium not found" }, { status: 404 });
  }
  if (moratorium.status !== "pending") {
    return NextResponse.json(
      { error: `Moratorium is already ${moratorium.status}` },
      { status: 422 }
    );
  }

  // On approval: re-validate the month hasn't been billed since the request was made
  if (action === "approve") {
    const { data: statement } = await admin
      .from("billing_statements")
      .select("id")
      .eq("contract_id", contractId)
      .eq("period_start", moratorium.moratorium_month)
      .in("status", ["finalized", "exported"])
      .maybeSingle();

    if (statement) {
      return NextResponse.json(
        { error: "A billing statement was finalized for this month since the request was made. Cannot approve." },
        { status: 422 }
      );
    }
  }

  const newStatus = action === "approve" ? "approved" : "rejected";

  const { data: updated, error } = await admin
    .from("contract_billing_moratoriums")
    .update({
      status: newStatus,
      authorized_by: profile.id,
      authorized_at: new Date().toISOString(),
      authorization_note: authorization_note ?? null,
    })
    .eq("id", moratoriumId)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const auditAction = action === "approve" ? "moratorium_approved" : "moratorium_rejected";
  await logAudit(admin, {
    entityType: "contract_billing_moratorium",
    entityId: moratoriumId,
    action: auditAction,
    performedBy: profile.id,
    changes: {
      status: { old: "pending", new: newStatus },
      ...(authorization_note ? { note: { old: null, new: authorization_note } } : {}),
    },
  });

  // Tell the person who asked, so they can ask again (same month allowed once
  // rejected) or move on.
  if (action === "reject" && moratorium.requested_by) {
    const { data: contract } = await admin
      .from("contracts")
      .select("contract_number")
      .eq("id", contractId)
      .maybeSingle();
    const month = new Date(`${moratorium.moratorium_month}T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
    await createNotification({
      userId: moratorium.requested_by,
      type: "moratorium_rejected",
      title: `Billing moratorium rejected — ${contract?.contract_number ?? "contract"} · ${month}`,
      body: `${profile.full_name ?? "An approver"} rejected it${authorization_note?.trim() ? `: ${authorization_note.trim()}` : "."} You can ask again from the contract's Billing moratorium section.`,
      url: `/contracts/${contractId}`,
      entityType: "contract",
      entityId: contractId,
    }).catch((err) => console.error("[moratoriums] reject notify failed:", err instanceof Error ? err.message : err));
  }

  return NextResponse.json(updated);
}

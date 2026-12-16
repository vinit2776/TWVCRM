import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { canRecordServiceReport } from "@/lib/procurement/amc-access";
import { poIdsCoveringAsset } from "@/lib/procurement/amc-assets";
import { recordVisitReport } from "@/lib/procurement/amc-visit-report-server";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accept"),
    po_id: z.string().uuid(),
    event_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Visit date is required"),
  }),
  z.object({ action: z.literal("reject"), note: z.string().trim().max(500).nullish() }),
]);

/**
 * POST /api/procurement/amc/vendor-uploads/[id]/review
 * Accept a vendor's QR upload as the visit report of one contract covering the asset, or reject it.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!canRecordServiceReport(dbUser.role)) {
    return NextResponse.json({ error: "Your role can't check vendor uploads" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;

  // Updates are not open to every signed-in user, so the write goes through the service client
  // once the role above is checked.
  const admin = createAdminClient();
  const { data: att } = await admin
    .from("amc_event_attachments")
    .select("id, asset_id, file_url, notes, uploaded_by_vendor, review_status")
    .eq("id", id)
    .maybeSingle();
  if (!att || !att.uploaded_by_vendor) return NextResponse.json({ error: "Upload not found" }, { status: 404 });
  if (att.review_status !== "pending") {
    return NextResponse.json({ error: "Someone has already checked this upload" }, { status: 409 });
  }

  const reviewed = { reviewed_by: dbUser.id, reviewed_at: new Date().toISOString() };

  if (input.action === "reject") {
    const { error } = await admin
      .from("amc_event_attachments")
      .update({ ...reviewed, review_status: "rejected", review_note: input.note ?? null })
      .eq("id", id)
      .eq("review_status", "pending");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await logAudit(supabase, {
      entityType: "facility_asset",
      entityId: att.asset_id as string,
      action: "update",
      performedBy: dbUser.id,
      changes: { vendor_upload_rejected: { old: null, new: input.note || "Rejected" } },
    });
    return NextResponse.json({ data: { status: "rejected" } });
  }

  const covering = await poIdsCoveringAsset(admin, att.asset_id as string);
  if (!covering.includes(input.po_id)) {
    return NextResponse.json({ error: "That contract does not cover this asset" }, { status: 422 });
  }

  // Claim it first so two people accepting at once cannot both record the visit.
  const { data: claimed } = await admin
    .from("amc_event_attachments")
    .update({ ...reviewed, review_status: "accepted" })
    .eq("id", id)
    .eq("review_status", "pending")
    .select("id");
  if (!claimed?.length) return NextResponse.json({ error: "Someone has already checked this upload" }, { status: 409 });

  const result = await recordVisitReport(supabase, dbUser.id, input.po_id, {
    event_date: input.event_date,
    report_file_url: att.file_url as string,
    asset_id: att.asset_id as string,
    notes: (att.notes as string | null) ?? null,
  });
  if ("response" in result) {
    // Nothing was recorded, so the upload goes back to waiting for a check.
    await admin
      .from("amc_event_attachments")
      .update({ review_status: "pending", reviewed_by: null, reviewed_at: null })
      .eq("id", id);
    return result.response;
  }

  await admin.from("amc_event_attachments").update({ event_id: result.data.event_id }).eq("id", id);
  return NextResponse.json({ data: result.data }, { status: 201 });
}

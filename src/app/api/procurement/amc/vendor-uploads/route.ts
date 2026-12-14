import { NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { canRecordServiceReport } from "@/lib/procurement/amc-access";
import { poIdsCoveringAsset } from "@/lib/procurement/amc-assets";

/**
 * GET /api/procurement/amc/vendor-uploads
 * Files vendors uploaded through an asset's QR page that nobody has checked yet, each with the
 * live AMC contracts covering that asset (an accepted file becomes a visit report on one of them).
 */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!canRecordServiceReport(dbUser.role)) return NextResponse.json({ data: [] });

  const { data: rows, error } = await supabase
    .from("amc_event_attachments")
    .select("id, asset_id, file_url, file_name, notes, vendor_name, created_at, asset:facility_assets!amc_event_attachments_asset_id_fkey(id, name, asset_code)")
    .eq("uploaded_by_vendor", true)
    .eq("review_status", "pending")
    .order("created_at", { ascending: true });
  if (error) {
    // The review columns arrive with a migration; until then there is nothing to check.
    if (error.code === "42703" || error.code === "PGRST204" || error.code === "PGRST205") return NextResponse.json({ data: [] });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const admin = createAdminClient();
  const assetIds = Array.from(new Set((rows ?? []).map((r) => r.asset_id as string)));
  const poByAsset = new Map<string, Array<{ id: string; po_number: string }>>();
  for (const assetId of assetIds) {
    const ids = await poIdsCoveringAsset(admin, assetId);
    if (ids.length === 0) continue;
    const { data: pos } = await admin
      .from("purchase_orders")
      .select("id, po_number")
      .in("id", ids)
      .eq("status", "ordered")
      .is("amc_terminated_at", null);
    poByAsset.set(assetId, pos ?? []);
  }

  return NextResponse.json({
    data: (rows ?? []).map((r) => ({ ...r, contracts: poByAsset.get(r.asset_id as string) ?? [] })),
  });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadAggregatorProfiles, priceCaseUnderProfile, todayIso } from "@/lib/case-profile-pricing";
import { activeProfile } from "@/lib/vo-billing-profile";

/**
 * What the case form shows before saving: whether the aggregator has a billing
 * profile, whether the case must choose who is billed, and the price it would
 * get. Uses the same function as case creation, so the preview cannot differ.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const q = request.nextUrl.searchParams;
  const months = Number(q.get("term_months"));
  const days = Number(q.get("term_extra_days") ?? 0);
  const billTo = q.get("bill_to");

  let profiles;
  try {
    profiles = await loadAggregatorProfiles(supabase, id);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not read the billing profile" }, { status: 500 });
  }
  const today = todayIso();
  const current = activeProfile(
    profiles.map((p) => ({ ...p, effective_from: p.profile.effective_from, version: p.profile.version })),
    today
  );
  if (!current) return NextResponse.json({ data: { has_profile: false } });

  const base = {
    has_profile: true,
    pricing_mode: current.profile.pricing_mode,
    bill_to_per_case: current.profile.bill_to === "per_case",
  };
  // Not enough chosen yet to price: say what the profile needs, no error.
  if (!q.get("purpose") || !Number.isInteger(months) || months < 1) {
    return NextResponse.json({ data: { ...base, ready: false } });
  }

  const priced = priceCaseUnderProfile(profiles, today, {
    purpose: q.get("purpose") as string,
    locationId: q.get("location_id") || null,
    termMonths: months,
    termExtraDays: Number.isInteger(days) ? days : 0,
    typedRate: q.get("rate") ? Number(q.get("rate")) : null,
    billTo: billTo === "aggregator" || billTo === "client" ? billTo : null,
  });
  if (priced.kind === "error") return NextResponse.json({ data: { ...base, ready: true, message: priced.message } });
  if (priced.kind === "none") return NextResponse.json({ data: { has_profile: false } });
  return NextResponse.json({
    data: {
      ...base,
      ready: true,
      fee: priced.fields.rate,
      customer_price: priced.fields.customer_price,
      payment_timing: priced.fields.payment_timing,
    },
  });
}

import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { billingProfileSchema } from "@/lib/billing-profile-schema";
import { logAudit } from "@/lib/audit";

const WRITE_ROLES = ["admin", "manager"];

// The tables arrive by a hand-applied migration; before it runs the tab should
// say so instead of failing.
function isMissingSchema(err: { code?: string; message?: string }) {
  return err.code === "42P01" || err.code === "PGRST205" || /does not exist|schema cache/i.test(err.message ?? "");
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("aggregator_billing_profiles")
    .select("*, lines:aggregator_billing_profile_lines(*, location:locations(id, name, code))")
    .eq("aggregator_id", id)
    .order("version", { ascending: false });

  if (error) {
    if (isMissingSchema(error)) return NextResponse.json({ data: [], schema_missing: true });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ data });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !WRITE_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Only an admin or manager can change a billing profile" }, { status: 403 });
  }

  const parsed = billingProfileSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Validation failed", details: parsed.error.issues }, { status: 400 });
  }
  const { lines, ...profile } = parsed.data;

  const admin = createAdminClient();
  const { data: agg } = await admin.from("aggregators").select("id").eq("id", id).maybeSingle();
  if (!agg) return NextResponse.json({ error: "Aggregator not found" }, { status: 404 });

  const { data: latest, error: latestErr } = await admin
    .from("aggregator_billing_profiles")
    .select("version")
    .eq("aggregator_id", id)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestErr) {
    const status = isMissingSchema(latestErr) ? 503 : 500;
    return NextResponse.json({ error: status === 503 ? "Billing profiles are not set up in this database yet" : latestErr.message }, { status });
  }
  const version = (latest?.version ?? 0) + 1;

  const { data: created, error: insertErr } = await admin
    .from("aggregator_billing_profiles")
    .insert({ ...profile, aggregator_id: id, version, created_by: dbUser.id })
    .select("*")
    .single();
  if (insertErr || !created) {
    // 23505: someone saved a version at the same moment.
    if (insertErr?.code === "23505") {
      return NextResponse.json({ error: "Another version was just saved. Reload and try again." }, { status: 409 });
    }
    return NextResponse.json({ error: insertErr?.message ?? "Could not save the profile" }, { status: 500 });
  }

  if (lines.length > 0) {
    const { error: linesErr } = await admin
      .from("aggregator_billing_profile_lines")
      .insert(lines.map((l) => ({ ...l, profile_id: created.id })));
    if (linesErr) {
      // Do not leave a profile with no prices in force.
      await admin.from("aggregator_billing_profiles").delete().eq("id", created.id);
      return NextResponse.json({ error: linesErr.message }, { status: 500 });
    }
  }

  logAudit(admin, {
    entityType: "aggregator",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      billing_profile: { old: latest ? `version ${latest.version}` : null, new: `version ${version}: ${profile.reason}` },
    },
  });

  return NextResponse.json({ data: { ...created, lines } }, { status: 201 });
}

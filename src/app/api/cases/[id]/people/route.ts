import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { casePeopleSchema } from "@/lib/validations";
import { logAudit } from "@/lib/audit";
import { CASE_PEOPLE_ROLES } from "@/lib/constants";

type Params = { params: Promise<{ id: string }> };

// The table arrives with a migration that production applies by hand.
const tableMissing = (error: { code?: string } | null) => error?.code === "PGRST205" || error?.code === "42P01";

async function caseTeamUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !(CASE_PEOPLE_ROLES as readonly string[]).includes(dbUser.role)) {
    return { error: NextResponse.json({ error: "Not authorized to see the people on a case" }, { status: 403 }) };
  }
  return { supabase, dbUser };
}

/** GET: the people behind a case. */
export async function GET(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const auth = await caseTeamUser();
  if (auth.error) return auth.error;

  const { data, error } = await auth.supabase
    .from("case_people")
    .select("id, full_name, pan, aadhaar_last4, is_signatory")
    .eq("case_id", id)
    .order("sort_order", { ascending: true });

  if (tableMissing(error)) return NextResponse.json({ data: [], available: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data, available: true });
}

/** PUT: replace the list. */
export async function PUT(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const auth = await caseTeamUser();
  if (auth.error) return auth.error;

  const parsed = casePeopleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Validation failed" }, { status: 400 });
  }

  const admin = await createAdminClient();
  const { data: existing, error: readError } = await admin.from("case_people").select("id").eq("case_id", id);
  if (tableMissing(readError)) {
    return NextResponse.json({ error: "The people list is not available yet: the database update is pending." }, { status: 503 });
  }
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 });

  const known = new Set((existing ?? []).map((p) => p.id as string));
  const rows = parsed.data.people.map((p, index) => ({
    // An id from another case is ignored, so it can't be used to move a person.
    id: p.id && known.has(p.id) ? p.id : crypto.randomUUID(),
    case_id: id,
    full_name: p.full_name,
    pan: p.pan,
    aadhaar_last4: p.aadhaar_last4,
    is_signatory: p.is_signatory,
    sort_order: index,
    updated_at: new Date().toISOString(),
  }));

  // Save first, then remove: a failure part way leaves extra people, never lost ones.
  if (rows.length) {
    const { error } = await admin.from("case_people").upsert(rows);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const kept = new Set(rows.map((r) => r.id));
  const removed = [...known].filter((personId) => !kept.has(personId));
  if (removed.length) {
    const { error } = await admin.from("case_people").delete().in("id", removed).eq("case_id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Counts only: names and PAN numbers stay out of the audit trail.
  logAudit(auth.supabase, {
    entityType: "case",
    entityId: id,
    action: "update",
    performedBy: auth.dbUser.id,
    changes: { people_list: { old: `${known.size} people`, new: `${rows.length} people, ${removed.length} removed` } },
  });

  return NextResponse.json({ data: rows.length });
}

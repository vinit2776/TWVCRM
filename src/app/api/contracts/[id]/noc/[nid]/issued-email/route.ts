import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { getActor } from "@/lib/addendum/server";
import { appOrigin, loadNocSettings } from "@/lib/noc/server";
import { canOrderNoc } from "@/lib/noc/rules";
import { loadNocBundle } from "@/lib/noc/bundle";
import { emailIssuedCertificate } from "@/lib/noc/issue";

/** POST: email the issued certificate to the customer (again, or for the first time if the first try failed). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; nid: string }> }) {
  const { id, nid } = await params;
  const supabase = await createClient();
  const who = await getActor(supabase);
  if ("error" in who) return who.error;
  if (!canOrderNoc(who.actor.role)) return NextResponse.json({ error: "Your role cannot email a NOC" }, { status: 403 });
  const admin = createAdminClient();
  if (!(await loadNocSettings(admin)).enabled) return NextResponse.json({ error: "The NOC service is not switched on." }, { status: 403 });
  const b = await loadNocBundle(admin, { id: nid });
  if (!b || b.noc.contract_id !== id) return NextResponse.json({ error: "NOC not found" }, { status: 404 });
  const r = await emailIssuedCertificate(admin, b, appOrigin(req.url), { id: who.actor.id, name: who.actor.name });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
  return NextResponse.json({ data: { emailed: true } });
}

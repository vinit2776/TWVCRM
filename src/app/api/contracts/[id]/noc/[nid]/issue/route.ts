import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { getActor } from "@/lib/addendum/server";
import { appOrigin, loadNocSettings } from "@/lib/noc/server";
import { canIssueNoc } from "@/lib/noc/rules";
import { issueNoc } from "@/lib/noc/issue";

/** POST: stamp, seal and issue the NOC (admin only; only once paid in full and the terms are accepted). Emails the certificate to the customer. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; nid: string }> }) {
  const { id, nid } = await params;
  const supabase = await createClient();
  const who = await getActor(supabase);
  if ("error" in who) return who.error;
  if (!canIssueNoc(who.actor.role)) return NextResponse.json({ error: "Only an admin can stamp, seal and issue a NOC." }, { status: 403 });
  const parsed = z.object({ confirm: z.literal(true) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Confirm the issue first." }, { status: 400 });
  const admin = createAdminClient();
  if (!(await loadNocSettings(admin)).enabled) return NextResponse.json({ error: "The NOC service is not switched on." }, { status: 403 });
  const r = await issueNoc(admin, { nocId: nid, contractId: id, actor: { id: who.actor.id, name: who.actor.name, role: who.actor.role }, origin: appOrigin(req.url) });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ data: { status: r.bundle.noc.status, emailed: r.emailed, emailProblem: r.emailProblem } });
}

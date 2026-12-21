import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { notifyRequesterRejected } from "@/lib/notify-rejected";
import {
  EXIT_ACCOUNTS_ROLES, EXIT_CHARGE_ROLES, EXIT_CLAIMS_APPROVE_ROLES, EXIT_SALES_CLEAR_ROLES, mayApproveClaims,
} from "@/lib/contract-exit";
import { getLiveExit, notifyExitRoles } from "@/lib/contract-exit-server";
import { getLiveSettlement } from "@/lib/exit-settlement-server";

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sales_clear"), note: z.string().trim().max(2000).optional() }),
  z.object({ action: z.literal("submit_claims") }),
  z.object({ action: z.literal("return_claims"), reason: z.string().trim().min(3, "Say what needs changing").max(2000) }),
  z.object({
    action: z.literal("approve_claims"),
    amounts: z.array(z.object({
      id: z.string().uuid(),
      approved_amount: z.number().min(0).max(10_000_000),
      note: z.string().trim().max(1000).optional(),
    })).default([]),
  }),
  z.object({
    action: z.literal("customer_informed"),
    informed_on: ymd,
    how: z.string().trim().min(2, "Say how the customer was told").max(200),
    response: z.string().trim().max(1000).optional(),
  }),
]);

const ROLES: Record<z.infer<typeof schema>["action"], readonly string[]> = {
  sales_clear: EXIT_SALES_CLEAR_ROLES,
  submit_claims: EXIT_CHARGE_ROLES,
  return_claims: EXIT_CLAIMS_APPROVE_ROLES,
  approve_claims: EXIT_CLAIMS_APPROVE_ROLES,
  customer_informed: EXIT_ACCOUNTS_ROLES,
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * POST /api/contracts/[id]/exit/steps — sign off one step of the exit.
 *
 *   sales_clear        step 2, sales
 *   submit_claims      step 3, Floor Incharge (no claims also approves them: nothing to verify)
 *   return_claims      step 4, manager sends them back to the floor
 *   approve_claims     step 4, manager approves the amounts (never whoever listed them)
 *   customer_informed  step 5, accounts records how the customer was told the charges
 *
 * Every write is conditional on the step's current state, so two people pressing
 * at once can't both succeed. Nothing reaches the customer.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!me) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });
  const body = parsed.data;
  if (!ROLES[body.action].includes(me.role)) {
    return NextResponse.json({ error: "This step isn't yours to sign off." }, { status: 403 });
  }

  const admin = createAdminClient();
  const exit = await getLiveExit(admin, id);
  if (!exit) return NextResponse.json({ error: "No exit in progress for this contract." }, { status: 404 });
  if (await getLiveSettlement(admin, exit.id)) {
    return NextResponse.json({ error: "This exit has been sent for refund approval, so its steps are locked." }, { status: 409 });
  }

  const now = new Date().toISOString();
  const { data: contract } = await admin
    .from("contracts")
    .select("contract_number, lead:leads!contracts_lead_id_fkey(first_name, last_name, company)")
    .eq("id", id).single();
  const lead = contract?.lead as unknown as { first_name: string | null; last_name: string | null; company: string | null } | null;
  const label = `${lead?.company || `${lead?.first_name ?? ""} ${lead?.last_name ?? ""}`.trim() || "Customer"} (${contract?.contract_number ?? "contract"})`;
  const url = `/contracts/${id}/exit`;

  /** Update the exit only while `mustBeEmpty` is still unset, so a double press can't both succeed. */
  const update = async (fields: Record<string, unknown>, mustBeEmpty: string) => {
    const { data, error } = await admin
      .from("contract_exits")
      .update({ ...fields, updated_at: now })
      .eq("id", exit.id)
      .is(mustBeEmpty, null)
      .select("id");
    if (error) return { error: error.message };
    return { changed: (data ?? []).length > 0 };
  };

  if (body.action === "sales_clear") {
    if (exit.sales_cleared_at) return NextResponse.json({ error: "Sales has already given clearance." }, { status: 409 });
    const r = await update(
      { sales_cleared_at: now, sales_cleared_by: me.id, sales_clearance_note: body.note || null }, "sales_cleared_at");
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 500 });
    if (!r.changed) return NextResponse.json({ error: "Sales has already given clearance." }, { status: 409 });
    logAudit(admin, { entityType: "contract", entityId: id, action: "exit_sales_cleared", performedBy: me.id, changes: { note: { old: null, new: body.note || null } } });
    return NextResponse.json({ ok: true });
  }

  const { data: chargeRows } = await admin
    .from("contract_exit_charges")
    .select("id, amount, added_by, updated_by")
    .eq("exit_id", exit.id);
  const charges = (chargeRows ?? []) as Array<{ id: string; amount: number; added_by: string | null; updated_by: string | null }>;

  if (body.action === "submit_claims") {
    if (exit.status !== "completed") {
      return NextResponse.json({ error: "Complete the exit first. The space is inspected once the customer has left." }, { status: 409 });
    }
    if (exit.claims_submitted_at) return NextResponse.json({ error: "The claims have already been submitted." }, { status: 409 });
    // No claims means nothing for a manager to verify, so step 4 is done too.
    const none = charges.length === 0;
    const r = await update(
      {
        claims_submitted_at: now, claims_submitted_by: me.id,
        inspection_done_at: now, inspection_done_by: me.id,
        ...(none && { claims_approved_at: now, claims_approved_by: me.id }),
      }, "claims_submitted_at");
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 500 });
    if (!r.changed) return NextResponse.json({ error: "The claims have already been submitted." }, { status: 409 });
    const total = round2(charges.reduce((n, c) => n + Number(c.amount), 0));
    logAudit(admin, { entityType: "contract", entityId: id, action: "exit_claims_submitted", performedBy: me.id, changes: { claims: { old: null, new: charges.length }, total: { old: null, new: total } } });
    await notifyExitRoles(admin, none ? EXIT_ACCOUNTS_ROLES : EXIT_CLAIMS_APPROVE_ROLES, {
      title: none ? `No claims on exit: ${label}` : `Claims to verify: ${label}`,
      body: none
        ? `${me.full_name ?? "The Floor Incharge"} found nothing to charge. Accounts can clear the dues.`
        : `${charges.length} claim${charges.length === 1 ? "" : "s"} · ₹${total.toLocaleString("en-IN")} before GST · listed by ${me.full_name ?? "the Floor Incharge"}`,
      url, contractId: id,
    });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "return_claims") {
    if (!exit.claims_submitted_at || exit.claims_approved_at) {
      return NextResponse.json({ error: "Only submitted claims that aren't approved yet can be sent back." }, { status: 409 });
    }
    const r = await update(
      { claims_submitted_at: null, claims_submitted_by: null, inspection_done_at: null, inspection_done_by: null, claims_returned_at: now, claims_returned_by: me.id, claims_return_reason: body.reason }, "claims_approved_at");
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 500 });
    if (!r.changed) return NextResponse.json({ error: "The claims were approved meanwhile." }, { status: 409 });
    logAudit(admin, { entityType: "contract", entityId: id, action: "exit_claims_returned", performedBy: me.id, changes: { reason: { old: null, new: body.reason } } });
    // The person who listed the claims is told by name; other floor managers get the team notice.
    await notifyRequesterRejected({
      requesterId: exit.claims_submitted_by,
      actorId: me.id,
      actorName: me.full_name,
      thing: "Exit claims",
      reference: label,
      reason: body.reason,
      verb: "sent back",
      nextStep: "Fix the claims and submit them again.",
      type: "exit_claims_returned",
      url,
      entityType: "contract",
      entityId: id,
    });
    await notifyExitRoles(admin, ["floor_manager"], {
      title: `Claims sent back: ${label}`,
      body: `${me.full_name ?? "The manager"}: ${body.reason}`,
      url, contractId: id,
    }, exit.claims_submitted_by && exit.claims_submitted_by !== me.id ? [exit.claims_submitted_by] : []);
    return NextResponse.json({ ok: true });
  }

  if (body.action === "approve_claims") {
    if (!exit.claims_submitted_at) return NextResponse.json({ error: "The Floor Incharge hasn't submitted the claims yet." }, { status: 409 });
    if (exit.claims_approved_at) return NextResponse.json({ error: "The claims have already been approved." }, { status: 409 });
    if (!mayApproveClaims(me.id, exit, charges)) {
      return NextResponse.json({ error: "You listed or changed these claims, so another manager has to approve them." }, { status: 403 });
    }
    const given = new Map(body.amounts.map((a) => [a.id, a]));
    for (const c of charges) {
      const a = given.get(c.id);
      const approved = a ? round2(a.approved_amount) : Number(c.amount);
      if (approved !== Number(c.amount) && !a?.note) {
        return NextResponse.json({ error: "Give a reason for every amount you change." }, { status: 400 });
      }
      if (approved > Number(c.amount)) {
        return NextResponse.json({ error: "An approved amount can't be more than what was asked. Send it back to the Floor Incharge instead." }, { status: 400 });
      }
    }
    // Lock the step first so a second approver can't run alongside.
    const r = await update(
      { claims_approved_at: now, claims_approved_by: me.id }, "claims_approved_at");
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 500 });
    if (!r.changed) return NextResponse.json({ error: "The claims have already been approved." }, { status: 409 });
    for (const c of charges) {
      const a = given.get(c.id);
      const approved = a ? round2(a.approved_amount) : Number(c.amount);
      const { error } = await admin.from("contract_exit_charges")
        .update({ approved_amount: approved, approval_note: a?.note || null })
        .eq("id", c.id);
      if (error) {
        // Undo the sign-off so the manager can try again with nothing half-saved.
        await admin.from("contract_exits").update({ claims_approved_at: null, claims_approved_by: null }).eq("id", exit.id);
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
    }
    const asked = round2(charges.reduce((n, c) => n + Number(c.amount), 0));
    const approvedTotal = round2(charges.reduce((n, c) => n + (given.has(c.id) ? given.get(c.id)!.approved_amount : Number(c.amount)), 0));
    logAudit(admin, { entityType: "contract", entityId: id, action: "exit_claims_approved", performedBy: me.id, changes: { asked: { old: null, new: asked }, approved: { old: null, new: approvedTotal } } });
    await notifyExitRoles(admin, EXIT_ACCOUNTS_ROLES, {
      title: `Claims approved: ${label}`,
      body: approvedTotal > 0
        ? `₹${approvedTotal.toLocaleString("en-IN")} before GST, approved by ${me.full_name ?? "a manager"}. Tell the customer, then raise the GST invoice.`
        : `All claims waived by ${me.full_name ?? "a manager"}. Clear any other dues.`,
      url, contractId: id,
    });
    return NextResponse.json({ ok: true });
  }

  // customer_informed
  if (!exit.claims_approved_at) return NextResponse.json({ error: "The claims aren't approved yet." }, { status: 409 });
  if (exit.damage_invoice_id) return NextResponse.json({ error: "The invoice has already been raised." }, { status: 409 });
  const r = await update(
    { customer_informed_on: body.informed_on, customer_informed_how: body.how, customer_response: body.response || null, customer_informed_by: me.id }, "damage_invoice_id");
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: 500 });
  logAudit(admin, {
    entityType: "contract", entityId: id, action: "exit_customer_informed", performedBy: me.id,
    changes: { informed_on: { old: exit.customer_informed_on ?? null, new: body.informed_on }, how: { old: exit.customer_informed_how ?? null, new: body.how }, response: { old: exit.customer_response ?? null, new: body.response || null } },
  });
  return NextResponse.json({ ok: true });
}

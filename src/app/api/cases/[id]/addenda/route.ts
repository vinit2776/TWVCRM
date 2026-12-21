import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { getActor } from "@/lib/addendum/server";
import { findSignedAgreements } from "@/lib/agreement-reset";
import { buildChangeOfNameText, validateParams, type ChangeOfNameParams } from "@/lib/addendum/change-of-name";
import {
  CASE_ADDENDUM_FEE_DEFAULT, CLOSED_CASE_STATUSES, VO_ADDENDUM_WORDING, canAuthorCaseAddendum,
} from "@/lib/addendum/case-addendum";
import { describeAddendum } from "@/lib/addendum/case-describe";

/**
 * GET /api/cases/[id]/addenda
 * The case's addenda, each with its fee and what is left, plus what the create form needs: the case's current client
 * details, whether the case can take an addendum at all, and the default fee.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const who = await getActor(supabase);
  if ("error" in who) return who.error;

  const { data: kase } = await supabase
    .from("cases")
    .select("id, case_number, status, client_name, client_company_name, client_entity_type, client_gst_number, client_pan_number, client_cin_number, client_city, client_state, represented_by_name, represented_by_designation")
    .eq("id", id)
    .single();
  if (!kase) return NextResponse.json({ error: "Case not found" }, { status: 404 });

  const { data: rows } = await supabase
    .from("case_addenda")
    .select("*, created_by_user:users!case_addenda_created_by_fkey(full_name), decided_by_user:users!case_addenda_decided_by_fkey(full_name)")
    .eq("case_id", id)
    .order("addendum_number", { ascending: true });

  const admin = createAdminClient();
  const addenda = await Promise.all(
    (rows ?? []).map(async (a) => ({ ...a, ...(await describeAddendum(admin, a, kase.case_number)) })),
  );

  const signed = await findSignedAgreements(admin, id);
  const hasOpen = (rows ?? []).some((a) => !["applied", "withdrawn"].includes(a.status));
  const closed = (CLOSED_CASE_STATUSES as readonly string[]).includes(kase.status);
  const canStart = signed.length > 0 && !closed && !hasOpen && canAuthorCaseAddendum(who.actor.role);
  const whyNot = canAuthorCaseAddendum(who.actor.role)
    ? closed ? `A ${kase.status} case cannot take an addendum.`
      : signed.length === 0 ? "This case has no signed agreement yet. Change the details from Edit instead."
      : hasOpen ? "An addendum is still open. Finish or withdraw it first."
      : null
    : "Your role cannot create an addendum.";

  return NextResponse.json({
    data: { addenda, case: kase, canStart, whyNot, defaultFee: CASE_ADDENDUM_FEE_DEFAULT },
  });
}

const createSchema = z.object({
  purpose: z.literal("change_of_name"),
  reason: z.string().trim().min(5, "Say why this is needed"),
  fee_amount: z.number().min(0, "The fee cannot be negative").max(100000, "That fee looks too high").default(CASE_ADDENDUM_FEE_DEFAULT),
  params: z.object({
    kind: z.enum(["same_entity", "new_entity"]),
    newName: z.string().trim().min(1),
    entityType: z.string().trim().min(1),
    gstin: z.string().trim().default(""),
    pan: z.string().trim().default(""),
    cin: z.string().trim().default(""),
    registeredAddress: z.string().trim().default(""),
    signatoryName: z.string().trim().min(1),
    signatoryDesignation: z.string().trim().default(""),
    effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    depositCarriesOver: z.boolean().default(true),
    companyTakesEarlierDues: z.boolean().default(false),
    outgoingAddress: z.string().trim().default(""),
    outgoingIsEntity: z.boolean().default(false),
    outgoingSignatoryName: z.string().trim().default(""),
    outgoingSignatoryDesignation: z.string().trim().default(""),
    docsHeld: z.array(z.string()).default([]),
  }),
});

/** POST /api/cases/[id]/addenda: starts a draft from the template. Sends nobody anything and raises no invoice. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const who = await getActor(supabase);
  if ("error" in who) return who.error;
  const { actor } = who;
  if (!canAuthorCaseAddendum(actor.role)) return NextResponse.json({ error: "Your role cannot create an addendum" }, { status: 403 });

  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const { reason, params: p, fee_amount: feeAmount } = parsed.data;

  const { data: kase } = await supabase
    .from("cases")
    .select("id, case_number, status, client_name, client_company_name, start_date, security_deposit")
    .eq("id", id)
    .single();
  if (!kase) return NextResponse.json({ error: "Case not found" }, { status: 404 });
  if ((CLOSED_CASE_STATUSES as readonly string[]).includes(kase.status)) {
    return NextResponse.json({ error: `A ${kase.status} case cannot take an addendum.` }, { status: 400 });
  }

  const admin = createAdminClient();
  const signed = await findSignedAgreements(admin, id);
  if (signed.length === 0) {
    return NextResponse.json({ error: "This case has no signed agreement yet. Change the client details from Edit instead." }, { status: 400 });
  }

  const { data: open } = await admin
    .from("case_addenda")
    .select("addendum_number")
    .eq("case_id", id)
    .not("status", "in", "(applied,withdrawn)");
  if (open && open.length > 0) {
    return NextResponse.json({ error: `Addendum ${open[0].addendum_number} is still open. Finish or withdraw it first.` }, { status: 409 });
  }

  const { data: firstAgreement } = await admin
    .from("case_agreements").select("created_at").eq("case_id", id).order("created_at", { ascending: true }).limit(1);

  const outgoingName = (kase.client_company_name as string | null)?.trim() || (kase.client_name as string | null)?.trim() || "";
  const full: ChangeOfNameParams = {
    ...p,
    outgoingName,
    agreementDate: (firstAgreement?.[0]?.created_at ?? "").toString().slice(0, 10),
    commencementDate: (kase.start_date ?? "").toString().slice(0, 10),
    contractNumber: kase.case_number,
    ...VO_ADDENDUM_WORDING,
    noDeposit: !(Number(kase.security_deposit) > 0),
  };
  const errors = validateParams(full);
  if (errors.length) return NextResponse.json({ error: errors[0], errors }, { status: 400 });

  const { data: last } = await admin
    .from("case_addenda").select("addendum_number").eq("case_id", id).order("addendum_number", { ascending: false }).limit(1);
  const number = (last?.[0]?.addendum_number ?? 0) + 1;
  const text = buildChangeOfNameText(full, number);

  const { data: row, error } = await admin
    .from("case_addenda")
    .insert({
      case_id: id, addendum_number: number, purpose: "change_of_name", status: "draft",
      params: full, reason, current_text: text, revision: 1, fee_amount: feeAmount, created_by: actor.id,
    })
    .select("*")
    .single();
  if (error || !row) return NextResponse.json({ error: error?.message ?? "Could not create the addendum" }, { status: 500 });

  await admin.from("case_addendum_revisions").insert({ addendum_id: row.id, revision: 1, text, source: "template", created_by: actor.id });
  logAudit(admin, {
    entityType: "case", entityId: id, action: "update", performedBy: actor.id,
    changes: { addendum_created: { old: null, new: `ADD-${number} (${p.kind === "same_entity" ? "name change" : "entity change"}, fee Rs ${feeAmount})` } },
  });
  return NextResponse.json({ data: row }, { status: 201 });
}

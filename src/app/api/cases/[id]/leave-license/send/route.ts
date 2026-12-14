import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { isDraftAgreement } from "@/lib/draft-watermark";
import { resolveWatermark } from "@/lib/agreement-watermark-server";
import { buildAgreementEmail, parseCcList, type AgreementEmailCase } from "@/lib/case-agreement-email";
import { load, first, emailContext, sendAgreementToCustomer, type RouteCase } from "@/lib/agreement-send";

type Params = { params: Promise<{ id: string }> };

const SEND_ROLES = ["admin", "manager", "sales_rep"];

/**
 * GET — what would be sent: recipient, subject, body and attachment name.
 *
 * The dialog renders this verbatim so the preview cannot drift from the send;
 * both call the same builder.
 */
export async function GET(_request: NextRequest, { params }: Params) {
  const { id: caseId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { caseRow, agreement } = await load(caseId);
  if (!caseRow) return NextResponse.json({ error: "Case not found" }, { status: 404 });
  if (!agreement) {
    return NextResponse.json({ error: "No leave & license agreement found" }, { status: 404 });
  }

  const email = buildAgreementEmail(caseRow as unknown as AgreementEmailCase, emailContext(agreement));
  const doc = first(agreement.signed_document) ?? first(agreement.generated_document);
  const draft = isDraftAgreement(agreement);

  const admin = await createAdminClient();
  const policy = await resolveWatermark({
    admin,
    caseId,
    caseRow: caseRow as RouteCase,
    agreement,
  });

  return NextResponse.json({
    data: {
      ...email,
      agreementStatus: agreement.status,
      attachmentName: doc
        ? (draft ? `DRAFT-${doc.file_name}` : doc.file_name)
        : null,
      isDraft: draft,
      hasPdf: !!doc?.file_path,
      watermark: {
        forced: policy.forced,
        settled: policy.settled,
        reason: policy.reason,
        route: policy.route,
      },
    },
  });
}

/** POST — send it, then record that it went out. */
export async function POST(request: NextRequest, { params }: Params) {
  const { id: caseId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !SEND_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Not authorized to send agreements" }, { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    cc?: string | string[];
    watermark?: boolean;
  };
  const { emails: cc, invalid } = parseCcList(body.cc);
  if (invalid.length) {
    return NextResponse.json(
      { error: `Not a valid email address: ${invalid.join(", ")}` },
      { status: 400 },
    );
  }

  const result = await sendAgreementToCustomer(supabase, {
    caseId,
    performedBy: dbUser.id,
    cc,
    requestedClean: body.watermark === false,
  });
  return result.ok
    ? NextResponse.json({ data: result.data })
    : NextResponse.json({ error: result.error }, { status: result.status });
}

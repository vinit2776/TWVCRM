import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/booking-aggregator-auth";
import { aggregatorSoaAttachment, emailAggregatorStatement } from "@/lib/booking-aggregator-server";
import { currentFyStartYear } from "@/lib/statement-of-account";
import { logAudit } from "@/lib/audit";

export const maxDuration = 30;

const ROLES = ["admin", "manager", "accounts", "sales_rep"] as const;

const fyFrom = (req: NextRequest) => Number(req.nextUrl.searchParams.get("fy")) || currentFyStartYear();

async function load(id: string) {
  const { data } = await createAdminClient().from("booking_aggregators").select("*").eq("id", id).maybeSingle();
  return data;
}

/** GET ?fy=<start year>: the statement of account as a PDF. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(ROLES);
  if ("response" in auth) return auth.response;
  const aggregator = await load(id);
  if (!aggregator) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const pdf = await aggregatorSoaAttachment(createAdminClient(), aggregator, fyFrom(req));
  return new NextResponse(new Uint8Array(pdf.content), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${pdf.filename}"`, "Cache-Control": "no-store" },
  });
}

/** POST ?fy=<start year>: email it to the aggregator. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(ROLES);
  if ("response" in auth) return auth.response;
  const aggregator = await load(id);
  if (!aggregator) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const admin = createAdminClient();
  const sent = await emailAggregatorStatement(admin, aggregator, fyFrom(req));
  if (!sent) return NextResponse.json({ error: "The email could not be sent. Try again." }, { status: 502 });
  void logAudit(admin, { entityType: "booking_aggregator", entityId: id, action: "update", performedBy: auth.user.id, changes: { statement_emailed_to: { old: null, new: aggregator.billing_email } } });
  return NextResponse.json({ data: { sent_to: aggregator.billing_email } });
}

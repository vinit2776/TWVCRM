import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/booking-aggregator-auth";
import { aggregatorPdfInput, findAggregatorStatement, loadAggregatorBooking, sendAggregatorProforma } from "@/lib/booking-aggregator-server";
import { generateBookingPiPdf } from "@/lib/booking-pi-pdf";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const ROLES = ["admin", "manager", "floor_manager", "sales_rep", "accounts", "fms", "office_admin", "coordinator"] as const;

/** GET: whether it has been sent, or `?preview=1` for the PDF. Writes nothing. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(ROLES);
  if ("response" in auth) return auth.response;
  const admin = createAdminClient();
  const booking = await loadAggregatorBooking(admin, id);
  if (!booking) return NextResponse.json({ error: "This is not an aggregator booking." }, { status: 404 });

  if (req.nextUrl.searchParams.get("preview") !== "1") {
    const statement = await findAggregatorStatement(admin, id);
    return NextResponse.json({ data: { sent_at: statement?.emailed_at ?? null, payment_status: statement?.payment_status ?? null, due_date: statement?.due_date ?? null } });
  }
  const input = aggregatorPdfInput(booking, 0);
  const doc = await generateBookingPiPdf(input);
  return new NextResponse(Buffer.from(doc.output("arraybuffer")), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${input.pi_number}.pdf"`, "Cache-Control": "no-store" },
  });
}

/** POST: email the proforma to the booking aggregator. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(ROLES);
  if ("response" in auth) return auth.response;
  const admin = createAdminClient();
  const result = await sendAggregatorProforma(admin, id, auth.user);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  void logAudit(admin, { entityType: "booking", entityId: id, action: "update", performedBy: auth.user.id, changes: { aggregator_proforma_sent_to: { old: null, new: result.sentTo } } });
  return NextResponse.json({ data: result });
}

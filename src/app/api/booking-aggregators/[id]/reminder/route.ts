import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/booking-aggregator-auth";
import { sendAggregatorReminders } from "@/lib/booking-aggregator-reminder";

export const maxDuration = 60;

/** POST: send this aggregator one reminder for everything it has not paid. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(["admin", "manager", "accounts", "sales_rep"]);
  if ("response" in auth) return auth.response;
  const [result] = await sendAggregatorReminders(createAdminClient(), { onlyAggregatorId: id, triggeredByUserId: auth.user.id });
  if (!result) return NextResponse.json({ error: "Nothing is unpaid for this booking aggregator." }, { status: 400 });
  if (result.status !== "sent") return NextResponse.json({ error: result.reason ?? "The reminder could not be sent." }, { status: 502 });
  return NextResponse.json({ data: result });
}

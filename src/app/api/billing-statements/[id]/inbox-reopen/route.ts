import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { isHandoffV2Enabled, setHandoffState } from "@/lib/tally-handoff-server";
import type { HandoffState } from "@/lib/tally-handoff";

/**
 * POST /api/billing-statements/[id]/inbox-reopen
 *
 * Undo for "Mark as accounted" (inbox-complete). Puts a closed inbox row back
 * to the state it was in just before it was closed, read from the audit trail
 * entry setHandoffState wrote at the time.
 *
 * Only a manual close from the inbox can be reopened here, and only back to a
 * state that close was allowed from. Rows closed any other way (paid via PI,
 * recategorized as a deposit, a credit note) are refused, because reopening
 * them would undo more than the click this is meant to reverse.
 *
 * Role gate: admin only.
 */
export const dynamic = "force-dynamic";

const REOPENABLE_TO: HandoffState[] = [
  "gst_sent",
  "gst_sent_awaiting_payment",
  "paid_awaiting_receipt_record",
];

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .maybeSingle();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 404 });
  if (dbUser.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can reopen a row" }, { status: 403 });
  }

  if (!(await isHandoffV2Enabled(supabase))) {
    return NextResponse.json({ error: "Tally handoff v2 is not enabled" }, { status: 409 });
  }

  const { data: statement } = await supabase
    .from("billing_statements")
    .select("id, handoff_state, voided_at")
    .eq("id", id)
    .maybeSingle();
  if (!statement) return NextResponse.json({ error: "Statement not found" }, { status: 404 });
  if (statement.voided_at) {
    return NextResponse.json({ error: "This statement is voided and can't be reopened" }, { status: 409 });
  }
  if (statement.handoff_state !== "complete") {
    return NextResponse.json({ error: "This row is not closed" }, { status: 409 });
  }

  // Read with the service client (caller is a verified admin) so a later
  // tightening of audit_trail's read policy can't hide the close entry.
  const admin = createAdminClient();
  const { data: lastClose } = await admin
    .from("audit_trail")
    .select("changes, created_at")
    .eq("entity_type", "billing_statement")
    .eq("entity_id", id)
    .eq("changes->handoff_state->>new", "complete")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const changes = (lastClose?.changes ?? {}) as {
    handoff_state?: { old?: string | null };
    trigger?: string;
  };
  const trigger = changes.trigger ?? "";
  const previous = changes.handoff_state?.old as HandoffState | null | undefined;

  if (!trigger.startsWith("inbox_manual_close") || !previous || !REOPENABLE_TO.includes(previous)) {
    return NextResponse.json(
      { error: "This row was not closed with Mark as accounted, so it can't be reopened here." },
      { status: 409 },
    );
  }

  await setHandoffState(supabase, id, previous, "inbox_reopen_by_admin", dbUser.id);

  return NextResponse.json({ ok: true, handoff_state: previous });
}

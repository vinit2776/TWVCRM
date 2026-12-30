import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { pingCronHealth } from "@/lib/cron-ping";
import { buildDayBook } from "@/lib/petty-cash-day-book";

/**
 * GET /api/petty-cash/day-book
 * Generates and emails the daily petty cash summary.
 * Called by Vercel cron at 6:30 PM IST daily. Requires `Authorization: Bearer $CRON_SECRET`.
 * ?date=YYYY-MM-DD regenerates a past day (still needs the secret).
 */
export async function GET(request: Request) {
  // Vercel cron sends this header; nothing else calls the route. Without the check anyone
  // with the URL could make it email the day book to accounts/admin on demand.
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const targetDate = searchParams.get("date") || new Date().toISOString().slice(0, 10);

  const supabase = await createAdminClient();

  const dayBook = await buildDayBook(supabase, targetDate);

  // Every exit records a run. Only the send-success path used to, so any day without
  // petty-cash activity left the health row frozen and the monitor could not tell
  // "nothing to send" from "never ran".
  if (!dayBook) {
    await pingCronHealth("petty-cash/day-book", "ok", { sent_to: 0, date: targetDate, skipped: "no transactions" });
    return NextResponse.json({ message: "No transactions today, skipping email." });
  }

  // Admin and accounts get it + accounts email addresses
  const { data: recipients } = await supabase
    .from("users")
    .select("email")
    .in("role", ["admin", "accounts"])
    .eq("is_active", true);

  const emails = (recipients || []).map((r) => r.email).filter(Boolean);
  if (emails.length === 0) {
    await pingCronHealth("petty-cash/day-book", "error", { date: targetDate, error: "no recipients" });
    return NextResponse.json({ message: "No recipients found" });
  }

  // 6. Send email
  const { error: emailErr } = await resend.emails.send({
    from: EMAIL_FROM,
    to: emails,
    subject: dayBook.subject,
    html: dayBook.html,
    replyTo: EMAIL_REPLY_TO,
  });

  if (emailErr) {
    await pingCronHealth("petty-cash/day-book", "error", { date: targetDate, error: emailErr.message.slice(0, 200) });
    return NextResponse.json({ error: emailErr.message }, { status: 500 });
  }

  await pingCronHealth("petty-cash/day-book", "ok", { sent_to: emails.length, date: targetDate });
  return NextResponse.json({ success: true, sent_to: emails.length, date: targetDate });
}

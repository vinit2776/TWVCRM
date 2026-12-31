"use client";

/** The "History" tab: calls, follow-up emails and automatic reminders, newest first. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { CALL_OUTCOMES, type CollectionCall } from "@/lib/collection-calls";
import type { CustomerIssue } from "@/lib/collection-issues";
import { formatCurrency, formatDate } from "@/lib/utils";

interface History {
  available: boolean;
  calls: CollectionCall[];
  emails: Array<{ id: string; created_at: string; subject: string | null; recipient: string; status: string; sender: { full_name: string } | null }>;
  reminders: Array<{ id: string; sent_at: string; stage_label: string; channel: string; recipient: string; status: string; delivery_note: string | null }>;
}

export function CallHistory({ statementIds, issues }: { statementIds: string[]; issues: CustomerIssue[] }) {
  const [data, setData] = useState<History | null>(null);
  const [error, setError] = useState("");
  const query = statementIds.slice(0, 50).join(",");

  useEffect(() => {
    let live = true;
    fetch(`/api/accounting/receivables/calls?statementIds=${query}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error);
        if (live) setData(json);
      })
      .catch((e) => live && setError(e instanceof Error && e.message ? e.message : "Could not load the history"));
    return () => { live = false; };
  }, [query]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />;

  const events = [
    ...data.calls.map((c) => ({ at: c.created_at, id: c.id, call: c, email: null, reminder: null })),
    ...data.emails.map((e) => ({ at: e.created_at, id: e.id, call: null, email: e, reminder: null })),
    ...data.reminders.map((r) => ({ at: r.sent_at, id: r.id, call: null, email: null, reminder: r })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  if (events.length === 0) return <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>;

  return (
    <ul className="space-y-2">
      {events.map(({ at, id, call, email, reminder }) => (
        <li key={id} className="rounded-lg border p-3 text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="text-[10px]">{call ? "Call" : email ? "Follow-up email" : "Automatic reminder"}</Badge>
            <span className="font-semibold">{call ? CALL_OUTCOMES[call.outcome] : email ? email.subject : reminder!.stage_label}</span>
            {(email?.status === "failed" || reminder?.status === "failed") && <Badge variant="outline" className="border-red-200 bg-red-50 text-[10px] text-red-700">Failed</Badge>}
          </div>
          <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {formatDate(at)}
            {call && ` · ${call.by ?? "Someone"} spoke to ${call.contact_name}${call.contact_phone ? ` (${call.contact_phone})` : ""}`}
            {email && ` · ${email.sender?.full_name ?? "Someone"} to ${email.recipient}`}
            {reminder && ` · ${reminder.channel} to ${reminder.recipient}`}
            {reminder?.delivery_note && ` · ${reminder.delivery_note}`}
          </div>
          {call?.notes && <p className="mt-1 whitespace-pre-wrap">{call.notes}</p>}
          {call?.promised_date && (
            <p className="mt-1 text-xs font-semibold">
              Promised {call.promised_amount ? `${formatCurrency(call.promised_amount)} ` : ""}by {formatDate(call.promised_date)}
            </p>
          )}
          {call && issues.filter((i) => i.callId === call.id).map((i) => (
            <Link key={i.id} href={i.href} className="mt-1 flex min-h-9 items-center text-xs font-semibold text-teal-700 hover:underline">
              {i.reference}
            </Link>
          ))}
          {call?.next_call_date && <p className="mt-1 text-xs">Call again on {formatDate(call.next_call_date)}</p>}
        </li>
      ))}
    </ul>
  );
}

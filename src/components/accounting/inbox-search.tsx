"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import {
  INBOX_SEARCH_GROUPS, INBOX_SEARCH_GROUP_LABELS, bookingHit, depositHit, inboxMatches, statementHit,
  type InboxHit, type InboxSearchGroup, type InboxSearchResults, type InboxTarget,
} from "@/lib/inbox-search";
import { canReviewPaymentReport } from "@/lib/queries/payment-reports";
import type { InboxResponse } from "@/lib/tally-handoff";
import type { DepositInboxRow } from "@/types";
import type { QueryListItem } from "@/lib/queries/types";

const PREVIEW = 5;

interface PendingBookingPayment {
  id: string;
  booking_number: string | null;
  customer: string;
  amount: number;
  payment_reference: string | null;
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { cache: "no-store", signal });
  if (!res.ok) throw new Error(url);
  return res.json() as Promise<T>;
}

/** Asks every list the inbox shows, with the same term. A list that fails is named, not dropped silently. */
async function searchInbox(term: string, canVerify: boolean, signal: AbortSignal) {
  const q = encodeURIComponent(term);
  const results: InboxSearchResults = {};
  const failed: string[] = [];
  let moreClosed = false;
  const add = (group: InboxSearchGroup, hits: InboxHit[]) => {
    if (hits.length) results[group] = [...(results[group] ?? []), ...hits];
  };
  const part = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      failed.push(name);
    }
  };

  await Promise.all([
    part("pending invoices", async () => {
      const d = await getJson<InboxResponse>(`/api/accounting/inbox?tab=open&q=${q}`, signal);
      add("billing_open", d.rows.map((r) => statementHit(r, false)));
      add("booking_open", d.booking_rows.map((r) => bookingHit(r, false)));
    }),
    part("closed invoices", async () => {
      const d = await getJson<InboxResponse>(`/api/accounting/inbox?tab=closed&q=${q}`, signal);
      moreClosed = !!d.has_more;
      add("billing_done", d.rows.map((r) => statementHit(r, true)));
      // The Closed list hides voided booking tasks, so there is nothing to open for them.
      add("booking_done", d.booking_rows.filter((r) => r.handoff_state === "complete").map((r) => bookingHit(r, true)));
    }),
    ...(["open", "closed"] as const).map((status) =>
      part(status === "open" ? "pending deposits" : "accounted deposits", async () => {
        const d = await getJson<{ rows: DepositInboxRow[] }>(`/api/accounting/inbox/deposits?tab=${status}&q=${q}`, signal);
        add(status === "open" ? "deposit_open" : "deposit_done", d.rows.map((r) => depositHit(r, status === "closed")));
      }),
    ),
    ...(canVerify
      ? [
          part("reported payments", async () => {
            const d = await getJson<{ items: QueryListItem[] }>(`/api/queries?tab=open&kind=payment_reported&q=${q}`, signal);
            add("verify", d.items.map((i) => ({
              id: i.id,
              title: i.entity?.title ?? "Reported payment",
              detail: [i.entity?.reference, i.reported_payment?.payment_reference].filter(Boolean).join(" · "),
              amount: i.reported_amount ?? null,
              target: {
                tab: "billing" as const,
                type: i.entity_type === "booking" ? ("bookings" as const) : ("contracts" as const),
                filter: "to_verify" as const,
                search: term,
              },
            })));
          }),
          part("booking payments", async () => {
            const d = await getJson<{ items: PendingBookingPayment[] }>("/api/accounting/booking-payments-pending", signal);
            add("verify", d.items
              .filter((i) => inboxMatches([i.customer, i.booking_number, i.payment_reference], term))
              .map((i) => ({
                id: i.id,
                title: i.customer,
                detail: [i.booking_number, i.payment_reference].filter(Boolean).join(" · "),
                amount: i.amount,
                target: { tab: "billing" as const, type: "bookings" as const, filter: "to_verify" as const, search: term },
              })));
          }),
        ]
      : []),
  ]);
  return { results, failed, moreClosed };
}

interface Props {
  term: string;
  currentUserRole: string;
  onPick: (target: InboxTarget) => void;
}

export function InboxSearchResultsList({ term, currentUserRole, onPick }: Props) {
  const [state, setState] = useState<{ term: string; results: InboxSearchResults; failed: string[]; moreClosed: boolean } | null>(null);
  const [expanded, setExpanded] = useState<InboxSearchGroup[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchInbox(term, canReviewPaymentReport(currentUserRole), controller.signal)
        .then((r) => { setState({ term, ...r }); setExpanded([]); })
        .catch(() => { /* aborted: a newer term is being searched */ });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, currentUserRole]);

  if (!state || state.term !== term) {
    return (
      <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Searching the whole inbox…
      </p>
    );
  }

  const groups = INBOX_SEARCH_GROUPS.filter((g) => state.results[g]?.length);
  const total = groups.reduce((n, g) => n + state.results[g]!.length, 0);

  return (
    <div className="space-y-5">
      {state.failed.length > 0 && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Could not search {state.failed.join(", ")}. Those results are missing.
        </p>
      )}
      {total === 0 ? (
        <p className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">
          Nothing in the Tally Inbox matches “{term}”. Invoices still awaiting payment are in Receivables, not here; press ⌘K to search everything.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{total} result{total === 1 ? "" : "s"}</p>
      )}
      {groups.map((g) => {
        const hits = state.results[g]!;
        const all = expanded.includes(g);
        const capped = g === "billing_done" && state.moreClosed;
        return (
          <section key={g}>
            <h2 className="mb-1.5 text-sm font-semibold">
              {INBOX_SEARCH_GROUP_LABELS[g]}{" "}
              <span className="font-normal text-muted-foreground">({hits.length}{capped ? "+" : ""})</span>
            </h2>
            <ul className="divide-y rounded-lg border">
              {(all ? hits : hits.slice(0, PREVIEW)).map((h) => (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => onPick(h.target)}
                    className="flex w-full items-center justify-between gap-4 px-3 py-2 text-left hover:bg-muted"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{h.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{h.detail}</span>
                    </span>
                    {h.amount != null && <span className="shrink-0 text-sm">{formatCurrency(h.amount)}</span>}
                  </button>
                </li>
              ))}
            </ul>
            {!all && hits.length > PREVIEW && (
              <button type="button" className="mt-1 text-xs text-primary hover:underline" onClick={() => setExpanded((e) => [...e, g])}>
                Show all {hits.length}
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}

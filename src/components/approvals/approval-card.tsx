"use client";

import Link from "next/link";
import { formatCurrency } from "@/lib/utils";
import type { ApprovalPriority, WaitingItem } from "@/lib/waiting-for-me-types";
import { DecisionBar, Facts, KindPill, Lines, NoReasonNote, Warning, dueLabel, headline, reference } from "./approval-parts";
import { ExpiryPill, PinControl } from "./expiry-parts";
import { CopyLinkButton } from "./copy-link-button";

/**
 * Phone layout: one card per request carrying everything needed to decide —
 * why, who, when, what exactly, how much — with Approve on the card itself.
 */
export function ApprovalCard({ item, priority }: { item: WaitingItem; priority: ApprovalPriority }) {
  const due = dueLabel(item.due_date);
  return (
    <div id={`card-${item.id}`} className={`space-y-2.5 rounded-xl border bg-card p-3 ${priority === "urgent" ? "border-l-4 border-l-red-600" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <KindPill label={item.label} />
            <ExpiryPill item={item} />
          </div>
          <Link href={item.link} className="mt-1 block text-[14.5px] font-semibold leading-snug hover:underline">
            {headline(item)}
          </Link>
          <p className="truncate font-mono text-[11.5px] text-muted-foreground">{reference(item)}</p>
        </div>
        {(item.amount != null || due) && (
          <div className="shrink-0 text-right">
            {item.amount != null && <p className="text-base font-bold tabular-nums">{formatCurrency(item.amount)}</p>}
            {due && <p className={`text-[11px] font-semibold ${due.late ? "text-red-700" : "text-muted-foreground"}`}>{due.text}</p>}
          </div>
        )}
      </div>
      <Facts item={item} columns={2} />
      <Lines item={item} />
      <Warning item={item} />
      <NoReasonNote item={item} />
      <DecisionBar item={item} compact />
      <div className="flex flex-wrap justify-end">
        <CopyLinkButton item={item} compact />
        <PinControl item={item} compact />
      </div>
    </div>
  );
}

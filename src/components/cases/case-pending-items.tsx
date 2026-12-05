"use client";

/** What is still pending before a case goes live, and the follow-up on money owed. */

import { useCallback, useEffect, useState } from "react";
import { Check, Clock, Lock, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { ActivationView, ReminderState, RequirementState, RequirementTab } from "@/lib/case-activation";
import { shortcutFor } from "@/lib/case-activation-shortcut";

const TAB_LABEL: Record<RequirementTab, string> = {
  documents: "KYC documents",
  compliance: "compliance checks",
  billing: "billing",
  agreement: "agreement",
};
const STATE_ICON = { done: Check, pending: Clock, waiting: Lock } as const;
const STATE_LABEL: Record<RequirementState, string> = { done: "Done", pending: "Pending", waiting: "Waiting" };
const STATE_CLASS: Record<RequirementState, string> = {
  done: "bg-emerald-100 text-emerald-800",
  pending: "bg-amber-100 text-amber-900",
  waiting: "bg-muted text-muted-foreground",
};
const REMINDER_LABEL: Record<ReminderState, string> = {
  scheduled: "Scheduled",
  due: "Due",
  on_hold: "On hold",
  not_covered: "Not covered",
};

export function CasePendingItems({
  caseId, version, onOpenTab, onChangeStatus,
}: {
  caseId: string;
  /** Changes when the case does, so the list reloads. */
  version: string;
  onOpenTab: (tab: string) => void;
  onChangeStatus: () => void;
}) {
  const [view, setView] = useState<ActivationView | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/cases/${caseId}/activation`);
      if (!res.ok) throw new Error();
      setView((await res.json()).data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [caseId]);

  useEffect(() => { load(); }, [load, version]);

  if (failed) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span>Could not load the pending items for this case.</span>
        <Button variant="outline" size="sm" className="bg-background" onClick={load}>Retry</Button>
      </div>
    );
  }
  if (!view || (!view.requirements && view.reminders.length === 0)) return null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="text-base">
          {!view.requirements ? "Payment still open"
            : view.pendingCount ? `Not active yet: ${view.pendingCount} ${view.pendingCount === 1 ? "item" : "items"} pending`
            : "Ready to be marked active"}
        </CardTitle>
        <Button variant="ghost" size="sm" onClick={load}>
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          Refresh
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {view.requirements && (
          <ul className="divide-y">
            {view.requirements.map((r) => {
              const Icon = STATE_ICON[r.state];
              const shortcut = shortcutFor(view.requirements!, r);
              return (
                <li key={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className={cn("inline-flex w-24 shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", STATE_CLASS[r.state])}>
                    <Icon className="h-3 w-3" />
                    {STATE_LABEL[r.state]}
                  </span>
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="text-sm font-medium">{r.title}</p>
                    <p className="text-xs text-muted-foreground">{r.detail}</p>
                  </div>
                  <span className="text-xs text-muted-foreground">{r.who}</span>
                  {shortcut && (
                    <Button
                      variant={r.state === "pending" ? "outline" : "ghost"}
                      size="sm"
                      onClick={() => (shortcut === "status" ? onChangeStatus() : onOpenTab(shortcut))}
                    >
                      {shortcut === "status" ? "Change status"
                        : r.state === "pending" && r.key === "documents" ? "Upload documents"
                        : `${r.state === "waiting" ? "First: " : "Go to "}${TAB_LABEL[shortcut]}`}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {view.billingNote && <p className="text-xs text-muted-foreground">{view.billingNote}</p>}

        {view.reminders.length > 0 && (
          <div className="space-y-2 border-t pt-3">
            <p className="text-sm font-medium">Payment reminders</p>
            {view.reminders.map((m) => (
              <div key={m.statementId} className="rounded-lg border px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="font-mono">{m.statementNumber}</span>
                    {" · "}{formatCurrency(m.total)}{m.partiallyPaid ? " (partly paid)" : ""}
                    {m.dueDate && <> · due {formatDate(m.dueDate)}</>}
                    {m.daysOverdue !== null && m.daysOverdue > 0 && <span className="text-red-600"> · {m.daysOverdue} days overdue</span>}
                  </span>
                  <Badge variant={m.state === "not_covered" ? "destructive" : "outline"}>{REMINDER_LABEL[m.state]}</Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {m.message} {m.sentCount > 0 ? `${m.sentCount} sent${m.lastSentAt ? `, last on ${formatDate(m.lastSentAt)}` : ""}.` : "None sent yet."}
                </p>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

"use client";

/** The six exit steps across the top: what's done, what's open now and who it's waiting on. */

import { Check } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { exitGuide, type ExitStepKey } from "@/lib/exit-guide";
import type { ExitView } from "@/lib/contract-exit-server";
import type { SettlementRow } from "@/lib/exit-settlement-server";

/** Where each step's card is on the exit page. */
export const EXIT_STEP_ANCHORS: Record<ExitStepKey, string> = {
  complete: "exit-notice",
  sales: "exit-sales",
  inspect: "exit-inspection",
  verify: "exit-verify",
  accounts: "exit-accounts",
  refund: "exit-settlement",
};

export function ExitGuide({ view, lastDayArrived }: { view: ExitView & { settlementRecord?: SettlementRow | null }; lastDayArrived: boolean }) {
  const p = view.process;
  const steps = exitGuide({
    exitStatus: view.exit.status,
    lastDay: view.exit.last_day,
    lastDayArrived,
    salesCleared: p.salesCleared,
    claimsSubmitted: p.claimsSubmitted,
    claimsReturned: p.claimsReturned,
    claimsApproved: p.claimsApproved,
    approvedClaimsTotal: p.approvedClaimsTotal,
    customerInformed: p.customerInformed,
    damageInvoiceRaised: p.damageInvoiceRaised,
    unpaidInvoices: view.settlement.unpaidInvoices,
    unbilledUsage: view.settlement.unbilledUsage,
    releasable: view.settlement.refund,
    settlement: view.settlementRecord ?? null,
  });
  const now = steps.filter((s) => s.showHelp);

  return (
    <Card>
      <CardContent className="space-y-3 pt-4">
        <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
          {steps.map((step, i) => (
            <li key={step.key}>
              <a
                href={`#${EXIT_STEP_ANCHORS[step.key]}`}
                className={`block h-full rounded-md border px-2.5 py-2 text-xs transition-colors hover:bg-muted/50 ${
                  step.state === "done" ? "border-green-200 bg-green-50"
                    : step.state === "current" ? "border-blue-400 bg-blue-50 ring-2 ring-blue-100"
                      : "border-border"
                }`}
              >
                <span className={`flex items-center gap-1 text-[11px] font-semibold ${step.state === "done" ? "text-green-700" : step.state === "current" ? "text-blue-700" : "text-muted-foreground"}`}>
                  {step.state === "done" ? <Check className="h-3 w-3" /> : null}
                  {i + 1}{step.state === "current" ? " · now" : ""}
                </span>
                <span className={`block text-[13px] font-medium leading-tight ${step.state === "later" ? "text-muted-foreground" : ""}`}>{step.title}</span>
                <span className="block text-muted-foreground">{step.who}</span>
              </a>
            </li>
          ))}
        </ol>
        {now.length > 0 && (
          <ul className="space-y-1">
            {now.map((step) => (
              <li key={step.key} className="rounded-md bg-blue-50 px-3 py-1.5 text-xs text-slate-800">
                <span className="font-medium">{step.title}:</span> {step.help}{" "}
                <a href={`#${EXIT_STEP_ANCHORS[step.key]}`} className="font-medium underline">Go there</a>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

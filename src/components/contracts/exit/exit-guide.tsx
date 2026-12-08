"use client";

/** Where this exit stands, what to do now and who does it. */

import { Check } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { exitGuide, type ExitStepKey } from "@/lib/exit-guide";
import type { ExitView } from "@/lib/contract-exit-server";
import type { SettlementRow } from "@/lib/exit-settlement-server";

const ANCHORS: Partial<Record<ExitStepKey, string>> = {
  inspect: "exit-inspection",
  dues: "exit-settlement",
  release: "exit-settlement",
  approve: "exit-settlement",
};

export function ExitGuide({ view, lastDayArrived }: { view: ExitView & { settlementRecord?: SettlementRow | null }; lastDayArrived: boolean }) {
  const steps = exitGuide({
    exitStatus: view.exit.status,
    lastDay: view.exit.last_day,
    lastDayArrived,
    inspectionDone: !!view.exit.inspection_done_at,
    unpaidInvoices: view.settlement.unpaidInvoices,
    unbilledUsage: view.settlement.unbilledUsage,
    releasable: view.depositAvailable,
    settlement: view.settlementRecord ?? null,
  });

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">What happens next</CardTitle></CardHeader>
      <CardContent>
        <ol className="space-y-1">
          {steps.map((step, i) => {
            const current = step.state === "current";
            const anchor = ANCHORS[step.key];
            return (
              <li key={step.key} className={`flex gap-3 rounded-md px-2 py-1.5 ${current ? "border border-blue-300 bg-blue-50" : ""}`}>
                <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${step.state === "done" ? "bg-green-100 text-green-800" : current ? "bg-blue-600 text-white" : "bg-muted text-muted-foreground"}`}>
                  {step.state === "done" ? <Check className="h-3 w-3" /> : i + 1}
                </span>
                <div className="min-w-0">
                  <p className={`text-sm font-medium ${step.state === "later" ? "text-muted-foreground" : ""}`}>
                    {step.title} <span className="text-xs font-normal text-muted-foreground">· {step.who}</span>
                  </p>
                  {step.showHelp && (
                    <p className="text-xs text-slate-700">
                      {step.help}
                      {anchor && <> <a href={`#${anchor}`} className="font-medium underline">Go there</a></>}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

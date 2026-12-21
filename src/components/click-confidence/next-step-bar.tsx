"use client";

import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Clock, AlertTriangle, CircleSlash, Info } from "lucide-react";
import { ACTOR_LABELS, type NextStep } from "@/lib/click-confidence/next-step";

/**
 * "What's left" on a record: the step tracker, then three lines (who acts now,
 * how to move it on, what finishes it) and how long it has waited. Red when late.
 */
function LineLink({ next }: { next: NextStep }) {
  if (!next.action?.href) return null;
  return (
    <>
      {" "}
      <Link href={next.action.href} className="font-medium underline underline-offset-2">{next.action.label}</Link>
    </>
  );
}

/** `actions`: the buttons that do the next step, placed in the bar so nobody has to hunt for them. */
export function NextStepBar({ next, actions }: { next: NextStep; actions?: ReactNode }) {
  if (next.info) {
    return (
      <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 flex items-start gap-2">
        <Info className="h-4 w-4 mt-0.5 flex-shrink-0 text-sky-600" aria-hidden />
        <span>
          {next.waitingOn}
          <LineLink next={next} />
        </span>
      </div>
    );
  }
  if (next.stopped) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 flex items-start gap-2">
        <CircleSlash className="h-4 w-4 mt-0.5 flex-shrink-0 text-slate-500" aria-hidden />
        <span>{next.waitingOn}<LineLink next={next} /></span>
      </div>
    );
  }
  if (next.finished) {
    return (
      <div className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900 flex items-start gap-2">
        <CheckCircle2 className="h-4 w-4 mt-0.5 flex-shrink-0 text-green-600" aria-hidden />
        <span><span className="font-semibold">Nothing left.</span> {next.waitingOn.replace(/^Nothing( left)?\.\s*/, "")}<LineLink next={next} /></span>
      </div>
    );
  }

  const late = next.late;
  const box = late ? "border-red-300 bg-red-50" : "border-amber-200 bg-amber-50/60";
  const cell = late ? "border-red-200 bg-white" : "border-amber-100 bg-white";
  const label = late ? "text-red-800" : "text-amber-900";

  return (
    <section aria-label="What's left on this record" className={`rounded-lg border-2 ${box} p-3 space-y-3`}>
      <div className={`flex items-center gap-1.5 text-sm font-semibold ${label}`}>
        {late ? <AlertTriangle className="h-4 w-4" aria-hidden /> : <Clock className="h-4 w-4" aria-hidden />}
        <span>
          {late ? "Late: " : "Not finished: "}
          {next.ageText ?? `${next.stepsLeft} step${next.stepsLeft === 1 ? "" : "s"} left`}
        </span>
        <span className="ml-auto text-[10px] font-medium uppercase tracking-wide opacity-70">{next.flowLabel}</span>
      </div>

      <ol className="flex items-start" aria-label="Steps">
        {next.steps.map((step, i) => (
          <Fragment key={step.label}>
            <li className="flex flex-col items-center" style={{ minWidth: 52 }} aria-current={step.status === "current" ? "step" : undefined}>
              <span
                className={`h-5 w-5 rounded-full flex items-center justify-center border-2 text-[10px] font-semibold ${
                  step.status === "done"
                    ? "bg-green-500 border-green-500 text-white"
                    : step.status === "current"
                    ? late ? "bg-red-600 border-red-600 text-white" : "bg-amber-500 border-amber-500 text-white"
                    : "border-gray-200 bg-white text-gray-300"
                }`}
              >
                {step.status === "done" ? <CheckCircle2 className="h-3 w-3" /> : String(i + 1)}
              </span>
              <span className={`text-[10px] mt-0.5 text-center leading-tight whitespace-pre-line ${
                step.status === "done" ? "text-green-700" : step.status === "current" ? "font-semibold text-foreground" : "text-muted-foreground opacity-60"
              }`}>
                {step.label}
              </span>
            </li>
            {i < next.steps.length - 1 && (
              <li aria-hidden className={`flex-1 h-0.5 mt-2.5 rounded-full ${step.status === "done" ? "bg-green-300" : "bg-gray-200"}`} />
            )}
          </Fragment>
        ))}
      </ol>

      <div className="grid gap-2 sm:grid-cols-3 text-xs">
        <div className={`rounded-md border ${cell} p-2`}>
          <p className={`text-[10px] uppercase tracking-wide ${label} opacity-80`}>Now waiting on</p>
          <p><span className="font-semibold">{ACTOR_LABELS[next.actor]}.</span> {next.waitingOn}</p>
        </div>
        <div className={`rounded-md border ${cell} p-2 space-y-1.5`}>
          <p className={`text-[10px] uppercase tracking-wide ${label} opacity-80`}>How to move it on</p>
          <p>{next.youCan}</p>
          {actions}
          {next.action?.href && (
            <Link
              href={next.action.href}
              className="inline-flex items-center gap-1 rounded bg-[#015E65] px-2 py-1 text-white hover:opacity-90"
            >
              {next.action.label} <ArrowRight className="h-3 w-3" />
            </Link>
          )}
        </div>
        <div className={`rounded-md border ${cell} p-2`}>
          <p className={`text-[10px] uppercase tracking-wide ${label} opacity-80`}>What finishes it</p>
          <p>{next.finishes}</p>
          <p className="mt-1 text-muted-foreground">{next.stepsLeft} step{next.stepsLeft === 1 ? "" : "s"} left</p>
        </div>
      </div>
    </section>
  );
}

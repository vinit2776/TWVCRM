import type { ReactNode } from "react";
import { Check } from "lucide-react";
import type { Lifecycle, LifeStep, LifeTurn } from "@/lib/petty-cash-lifecycle";
import { cn } from "@/lib/utils";

const NEXT_TONE: Record<LifeTurn, string> = {
  you: "border-2 border-orange-500 bg-orange-50 text-orange-900",
  wait: "border border-blue-300 bg-blue-50 text-blue-900",
  back: "border-2 border-red-500 bg-red-50 text-red-800",
  done: "border border-green-300 bg-green-50 text-green-800",
};
const NEXT_LEAD: Record<LifeTurn, string> = { you: "Your next step: ", wait: "Waiting: ", back: "Sent back: ", done: "" };

function dotTone(step: LifeStep, turn: LifeTurn) {
  if (step.state === "done") return "bg-green-600 text-white";
  if (step.state === "missed") return "bg-amber-100 text-amber-800";
  if (step.state === "later") return "bg-muted text-muted-foreground";
  if (turn === "back") return "bg-red-500 text-white ring-4 ring-red-200";
  if (turn === "wait") return "bg-blue-600 text-white ring-4 ring-blue-200";
  return "bg-orange-500 text-white ring-4 ring-orange-200";
}

/** The steps of one slip (across, or down on a phone) and the one thing that happens next. */
export function SlipLifecycle({ life, action }: { life: Lifecycle; action?: ReactNode }) {
  return (
    <div className="space-y-3">
      <ol className="flex flex-col sm:flex-row" aria-label="Steps">
        {life.steps.map((step, i) => {
          // The line into a step is green once that step has been reached.
          const reached = step.state !== "later";
          const nextReached = i + 1 < life.steps.length && life.steps[i + 1].state !== "later";
          return (
            <li key={step.label} aria-current={step.state === "current" ? "step" : undefined}
              className="relative flex gap-3 pb-3 last:pb-0 sm:flex-1 sm:flex-col sm:items-center sm:gap-1 sm:pb-0 sm:text-center">
              {i > 0 && <span aria-hidden className={cn("hidden sm:block absolute top-3.5 right-1/2 h-0.5 w-full", reached ? "bg-green-600" : "bg-muted")} />}
              {i + 1 < life.steps.length && <span aria-hidden className={cn("sm:hidden absolute left-3.5 top-7 bottom-0 w-0.5", nextReached ? "bg-green-600" : "bg-muted")} />}
              <span className={cn("relative z-[1] flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold", dotTone(step, life.turn))}>
                {step.state === "done" ? <Check className="h-4 w-4" aria-label="done" /> : i + 1}
              </span>
              <span className={cn("text-xs pt-1 sm:pt-0 px-0.5", step.state === "current" ? "font-semibold" : "text-muted-foreground")}>
                {step.label}
                <span className="block text-[11px] font-normal text-muted-foreground">
                  {[step.who, step.detail].filter(Boolean).join(" · ")}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-md px-3 py-2 text-sm", NEXT_TONE[life.turn])}>
        <span><strong>{NEXT_LEAD[life.turn]}</strong>{life.next}</span>
        {action}
      </div>
    </div>
  );
}

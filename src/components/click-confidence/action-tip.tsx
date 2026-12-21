"use client";

import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CLICK_SIZE_DOT, CLICK_SIZE_LABELS, type ClickAction } from "@/lib/click-confidence/actions";

export function SizeDot({ action, className = "" }: { action: ClickAction; className?: string }) {
  return (
    <span
      aria-hidden
      title={CLICK_SIZE_LABELS[action.size]}
      className={`inline-block h-2 w-2 rounded-full flex-shrink-0 ${CLICK_SIZE_DOT[action.size]} ${className}`}
    />
  );
}

/** The four answers, in the same order everywhere. */
export function ActionFacts({ action, showFinishes = false }: { action: ClickAction; showFinishes?: boolean }) {
  return (
    <dl className="space-y-1.5 text-left">
      <div className="flex items-center gap-1.5 text-[11px] font-medium">
        <SizeDot action={action} />
        <span>{CLICK_SIZE_LABELS[action.size]}</span>
      </div>
      <Fact label="What happens" text={action.does} />
      <Fact label="Who is told" text={action.whoIsTold} />
      <Fact label="If it's a mistake" text={action.undo} />
      <Fact label="What's next" text={action.next} />
      {showFinishes && <Fact label="What finishes this" text={action.finishes} strong />}
    </dl>
  );
}

/**
 * The same four answers laid out in a row, for the top of a dialog that already
 * previews the click (so it doesn't need a second check box on top).
 */
export function ActionFactsStrip({ action }: { action: ClickAction }) {
  return (
    <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium">
        <SizeDot action={action} />
        <span>{CLICK_SIZE_LABELS[action.size]}</span>
      </div>
      <dl className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
        <Fact label="What happens" text={action.does} />
        <Fact label="Who is told" text={action.whoIsTold} />
        <Fact label="If it's a mistake" text={action.undo} />
        <Fact label="What's next" text={action.next} />
      </dl>
    </div>
  );
}

function Fact({ label, text, strong = false }: { label: string; text: string; strong?: boolean }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wide opacity-70">{label}</dt>
      <dd className={strong ? "font-semibold" : undefined}>{text}</dd>
    </div>
  );
}

/**
 * Says what a button does before it is pressed. Hover or keyboard focus shows it
 * on a computer; on a touch screen a small (i) next to the button opens the same
 * text on tap. The button is passed as the child and behaves exactly as before.
 */
export function ActionTip({
  action,
  children,
  block = false,
}: {
  action: ClickAction;
  children: React.ReactElement;
  /** For a full-width button: the wrapper fills the row instead of shrinking it. */
  block?: boolean;
}) {
  return (
    <span className={block ? "flex w-full items-center gap-1" : "inline-flex items-center gap-1"}>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>{children}</TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs text-xs">
            <ActionFacts action={action} />
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`What does ${action.button} do?`}
            className="hidden pointer-coarse:inline-flex text-muted-foreground"
          >
            <Info className="h-4 w-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="max-w-xs text-sm">
          <ActionFacts action={action} />
        </PopoverContent>
      </Popover>
    </span>
  );
}

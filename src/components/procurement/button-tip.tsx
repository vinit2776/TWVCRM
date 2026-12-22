"use client";

import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AMC_ACTIONS, tipText, type ActionKey } from "@/lib/procurement/amc-what-happens";

/**
 * Says what a button will do before it is pressed. Hover or focus shows it on a computer;
 * on a touch screen a small (i) next to the button opens the same text on tap.
 * The button itself is passed as the child and behaves exactly as before.
 */
export function ButtonTip({ action, children }: { action: ActionKey; children: React.ReactElement }) {
  const text = tipText(action);
  const undo = AMC_ACTIONS[action].undo;
  return (
    <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>{children}</TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs space-y-1">
            <p>{text}</p>
            <p className="opacity-80">If it is a mistake: {undo}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`What does ${AMC_ACTIONS[action].button} do?`} className="hidden pointer-coarse:inline-flex text-muted-foreground">
            <Info className="h-4 w-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="max-w-xs space-y-1 text-sm">
          <p>{text}</p>
          <p className="text-muted-foreground">If it is a mistake: {undo}</p>
        </PopoverContent>
      </Popover>
    </span>
  );
}

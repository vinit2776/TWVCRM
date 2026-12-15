"use client";

import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  canSkipCheck,
  isCheckSkipped,
  needsCheck,
  setCheckSkipped,
  type ClickAction,
} from "@/lib/click-confidence/actions";
import { ActionFacts, SizeDot } from "./action-tip";

interface PendingCheck {
  action: ClickAction;
  /** What the confirm button says: the result, e.g. "Send to Acme", never "OK". */
  confirmLabel: string;
  /** One line naming the record, e.g. "TWV-BS-0690 · Acme Studios · ₹59,000". */
  subject?: string;
  run: () => void;
}

/**
 * The check box before an amber or red click. Use the hook, render `dialog`
 * once, and wrap each button's handler with `confirm(...)`. Safe clicks, and
 * amber clicks the person has switched off, run straight away.
 */
export function useActionCheck() {
  const [pending, setPending] = useState<PendingCheck | null>(null);
  const [skipNext, setSkipNext] = useState(false);

  const confirm = useCallback((check: PendingCheck) => {
    const { action } = check;
    if (!needsCheck(action.size) || (canSkipCheck(action.size) && isCheckSkipped(action.key))) {
      check.run();
      return;
    }
    setSkipNext(false);
    setPending(check);
  }, []);

  const close = () => setPending(null);

  const proceed = () => {
    if (!pending) return;
    if (skipNext && canSkipCheck(pending.action.size)) setCheckSkipped(pending.action.key, true);
    const run = pending.run;
    setPending(null);
    run();
  };

  const isRed = pending?.action.size === "final";

  const dialog = (
    <Dialog open={!!pending} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="sm:max-w-md">
        {pending && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <SizeDot action={pending.action} className="h-2.5 w-2.5" />
                {pending.action.button}
              </DialogTitle>
              {pending.subject && <DialogDescription>{pending.subject}</DialogDescription>}
            </DialogHeader>
            <div className="rounded-md border bg-muted/40 p-3 text-sm">
              <ActionFacts action={pending.action} showFinishes />
            </div>
            {canSkipCheck(pending.action.size) && (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={skipNext} onChange={(e) => setSkipNext(e.target.checked)} />
                Don&apos;t show this check again for {pending.action.button}
              </label>
            )}
            <DialogFooter className="gap-2">
              <Button variant="ghost" onClick={close}>Not now</Button>
              <Button
                onClick={proceed}
                autoFocus
                className={isRed ? "bg-red-600 text-white hover:bg-red-700" : undefined}
              >
                {pending.confirmLabel}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );

  return { confirm, dialog };
}

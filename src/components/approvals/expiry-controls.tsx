"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/utils";
import { APPROVAL_EXPIRY_DAYS } from "@/lib/approval-expiry";
import { summarizeRun, type ExpiryRunResult } from "@/lib/approval-expiry-run-plan";

export interface NextRunPreview {
  /** Items the next run will close. */
  count: number;
  /** Their amounts added up, in rupees. */
  total: number;
  /** Lapsed items it will leave for a person. */
  skipped: number;
  /** Lapsed items over the per-run cap, closed on a later run. */
  overCap: number;
}

type Pending = "enable" | "disable" | "run_now" | null;

/** Admin switch and "Run now" for the 14-day approval expiry. The API checks the role again. */
export function ExpiryControls({ enabled, preview }: { enabled: boolean; preview: NextRunPreview }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<Pending>(null);
  const [busy, setBusy] = useState<Pending>(null);
  const [result, setResult] = useState<ExpiryRunResult | null>(null);
  // Set by the admin's own action: a refresh served from a stale settings cache must not flip the switch back.
  const [on, setOn] = useState(enabled);

  async function send(action: Exclude<Pending, null>) {
    setBusy(action);
    try {
      const res = await fetch("/api/admin/approval-expiry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error || "That did not work");
        return;
      }
      if (action === "run_now") {
        setResult(json as ExpiryRunResult);
        toast.success(summarizeRun(json as ExpiryRunResult));
      } else {
        setOn(action === "enable");
        toast.success(action === "enable" ? "Expiry switched on" : "Expiry switched off");
      }
      setConfirm(null);
      router.refresh();
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setBusy(null);
    }
  }

  const willClose = `${preview.count} approval${preview.count === 1 ? "" : "s"}${preview.total > 0 ? ` (${formatCurrency(preview.total)} in all)` : ""}`;

  return (
    <div className="space-y-3 rounded-xl border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">Expiry is {on ? "on" : "off"}</p>
          <p className="text-xs text-muted-foreground">
            {on
              ? "Lapsed approvals are closed each night at 2:00 am."
              : `Nothing lapses until it is switched on. The next run would close ${willClose}.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {on ? (
            <>
              <Button size="sm" onClick={() => setConfirm("run_now")} disabled={busy !== null}>Run now</Button>
              <Button size="sm" variant="outline" onClick={() => setConfirm("disable")} disabled={busy !== null}>Switch off</Button>
            </>
          ) : (
            <Button size="sm" onClick={() => setConfirm("enable")} disabled={busy !== null}>Switch on</Button>
          )}
        </div>
      </div>

      {result && <RunResult result={result} />}

      <Dialog open={confirm !== null} onOpenChange={(o) => !o && busy === null && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm === "enable" ? "Switch expiry on?" : confirm === "disable" ? "Switch expiry off?" : "Run expiry now?"}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 text-sm">
                {confirm === "disable" ? (
                  <p>Nothing more lapses until it is switched on again. Items already closed stay closed.</p>
                ) : (
                  <>
                    <p>
                      {confirm === "enable" ? "The next nightly run" : "This run"} will close <strong>{willClose}</strong> that waited more than {APPROVAL_EXPIRY_DAYS} days,
                      as a reject with the reason &ldquo;Expired: not acted on in {APPROVAL_EXPIRY_DAYS} days, please raise again&rdquo;. Rent months become cancelled.
                      Nobody is notified: requesters see it under My requests.
                    </p>
                    {preview.skipped > 0 && <p>{preview.skipped} lapsed item{preview.skipped === 1 ? " is" : "s are"} left for a person (listed on this page).</p>}
                    {preview.overCap > 0 && <p>{preview.overCap} more will be closed on the following nights (at most 200 a run).</p>}
                    <p className="font-medium text-red-700">This can&rsquo;t be undone. People will have to raise these again.</p>
                  </>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)} disabled={busy !== null}>Cancel</Button>
            <Button
              variant={confirm === "disable" ? "default" : "destructive"}
              onClick={() => confirm && send(confirm)}
              disabled={busy !== null}
            >
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {confirm === "enable" ? "Switch on" : confirm === "disable" ? "Switch off" : `Close ${preview.count} now`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RunResult({ result }: { result: ExpiryRunResult }) {
  return (
    <div className="space-y-2 border-t pt-3 text-sm">
      <p className="font-medium">Last run: {summarizeRun(result)}</p>
      {result.skipped.length > 0 && (
        <details>
          <summary className="cursor-pointer text-amber-800">Skipped ({result.skipped.length})</summary>
          <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
            {result.skipped.map((s) => (
              <li key={`${s.kind}-${s.id}`}>{s.label} · {s.title}: {s.why}</li>
            ))}
          </ul>
        </details>
      )}
      {result.failed.length > 0 && (
        <details open>
          <summary className="cursor-pointer text-red-700">Failed ({result.failed.length})</summary>
          <ul className="mt-1 space-y-0.5 text-xs text-red-700">
            {result.failed.map((f) => (
              <li key={`${f.kind}-${f.id}`}>{f.label} · {f.title}: {f.error}</li>
            ))}
          </ul>
        </details>
      )}
      {result.expired.length > 0 && (
        <details>
          <summary className="cursor-pointer">Closed ({result.expired.length})</summary>
          <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
            {result.expired.map((e) => (
              <li key={`${e.kind}-${e.id}`}>{e.label} · {e.title}{e.note ? ` (${e.note})` : ""}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

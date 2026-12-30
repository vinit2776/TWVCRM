"use client";

import { useEffect, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SendPreviewPanel } from "@/components/shared/send-preview-panel";
import { ActionFactsStrip } from "@/components/click-confidence/action-tip";
import type { ClickAction } from "@/lib/click-confidence/actions";
import { readPreviewResponse, sendChannelsLabel, type SendPreview } from "@/lib/send-preview";

/**
 * "Check, then send" for a send that has no form of its own: it loads the
 * send route's preview (built by the same code that sends, with no side
 * effect), shows it, and only sends when the user presses the button, which
 * names the channels.
 *
 * `previewUrl` is POSTed with `previewBody` + `{ preview: true }`. The route
 * answers `{ preview }`, or `{ preview: null, previewUnavailable }` for a send
 * it can't preview yet; the user can still send after reading that. If the
 * route refuses, the reason is shown and the button is off.
 */
export function SendPreviewConfirmDialog({
  open, onOpenChange, title, subtitle, facts, previewUrl, previewBody, onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  facts?: ClickAction;
  previewUrl: string;
  previewBody?: Record<string, unknown>;
  onConfirm: () => Promise<void> | void;
}) {
  const [preview, setPreview] = useState<SendPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const bodyKey = JSON.stringify(previewBody ?? {});

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPreview(null);
    setError(null);
    setLoading(true);
    (async () => {
      try {
        const res = await fetch(previewUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...(previewBody ?? {}), preview: true }),
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        const read = readPreviewResponse(res.status, json);
        setPreview(read.preview);
        setError(read.error);
      } catch {
        if (!cancelled) setError("network error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // bodyKey stands in for previewBody.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, previewUrl, bodyKey]);

  const send = async () => {
    setSending(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } finally {
      setSending(false);
    }
  };

  const nothingToSend = !!preview && !preview.blocked && !preview.email && !preview.whatsapp;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!sending) onOpenChange(o); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Send className="h-5 w-5" />{title}</DialogTitle>
          {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
        </DialogHeader>
        {facts && <ActionFactsStrip action={facts} />}
        <SendPreviewPanel preview={preview} loading={loading} error={error} />
        {nothingToSend && (
          <p className="text-xs text-amber-800">No email is on file, so nothing will be emailed. {preview.razorpay ? "Add one on the lead first, or share the payment link yourself." : "Add one on the lead first."}</p>
        )}
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={sending}>Not now</Button>
          <Button onClick={send} disabled={sending || loading || !!preview?.blocked}>
            {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {sending ? "Sending…" : preview ? sendChannelsLabel(preview) : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

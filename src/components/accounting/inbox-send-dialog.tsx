"use client";

import { useState } from "react";
import { X, Plus, Send, Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { CustomerEmailPreview, type CustomerEmailPreviewData } from "./customer-email-preview";
import { ActionFacts } from "@/components/click-confidence/action-tip";
import type { ClickAction } from "@/lib/click-confidence/actions";

interface InboxSendDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Saved billing distribution list — cannot be removed. Primary email first. */
  savedRecipients: string[];
  sending: boolean;
  onConfirm: (extraRecipients: string[]) => void;
  /** The email as it will go out, minus recipients (those follow the list + one-time extras below). */
  preview?: Omit<CustomerEmailPreviewData, "to"> | null;
  /** The preview is on its way, or why it couldn't be loaded. */
  previewStatus?: string | null;
  /** What this send does, who is told and what finishes it. */
  action?: ClickAction;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function InboxSendDialog({
  open,
  onOpenChange,
  savedRecipients,
  sending,
  onConfirm,
  preview,
  previewStatus,
  action,
}: InboxSendDialogProps) {
  const [extraInput, setExtraInput] = useState("");
  const [extras, setExtras] = useState<string[]>([]);
  const [inputError, setInputError] = useState<string | null>(null);

  function addExtra() {
    const val = extraInput.trim().toLowerCase();
    if (!val) return;
    if (!EMAIL_RE.test(val)) { setInputError("Invalid email address"); return; }
    if (savedRecipients.includes(val) || extras.includes(val)) { setInputError("Already in list"); return; }
    setExtras((prev) => [...prev, val]);
    setExtraInput("");
    setInputError(null);
  }

  function removeExtra(email: string) {
    setExtras((prev) => prev.filter((e) => e !== email));
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") { e.preventDefault(); addExtra(); }
  }

  function handleConfirm() {
    onConfirm(extras);
    // reset one-time extras after confirming
    setExtras([]);
    setExtraInput("");
    setInputError(null);
  }

  function handleClose(v: boolean) {
    if (!sending) {
      onOpenChange(v);
      setExtras([]);
      setExtraInput("");
      setInputError(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className={preview ? "max-w-2xl max-h-[90vh] overflow-y-auto" : "max-w-md"}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Send className="h-4 w-4 text-primary" />
            Send GST Invoice to Customer
          </DialogTitle>
          <DialogDescription>
            The invoice PDF will be emailed to all addresses below.
          </DialogDescription>
        </DialogHeader>

        {action && (
          <div className="rounded-md border bg-muted/40 p-3 text-xs">
            <ActionFacts action={action} showFinishes />
          </div>
        )}

        {/* Saved distribution list — read-only */}
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Billing distribution list
          </p>
          <div className="rounded-md border bg-muted/30 p-3 space-y-1.5">
            {savedRecipients.length === 0 ? (
              <p className="text-sm text-muted-foreground">No email on file</p>
            ) : (
              savedRecipients.map((email, i) => (
                <div key={email} className="flex items-center gap-2 text-sm">
                  <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span className="font-mono text-xs">{email}</span>
                  {i === 0 && (
                    <span className="ml-auto text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded font-medium">
                      Primary
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* One-time extras */}
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Add one-time recipient (this send only)
          </p>
          <div className="flex gap-2">
            <Input
              placeholder="colleague@company.com"
              value={extraInput}
              onChange={(e) => { setExtraInput(e.target.value); setInputError(null); }}
              onKeyDown={handleKeyDown}
              disabled={sending}
              className="h-8 text-sm"
            />
            <Button variant="outline" size="sm" onClick={addExtra} disabled={sending || !extraInput.trim()}>
              <Plus className="h-4 w-4" />
            </Button>
          </div>
          {inputError && <p className="text-xs text-destructive">{inputError}</p>}
          {extras.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {extras.map((email) => (
                <span
                  key={email}
                  className="inline-flex items-center gap-1 text-xs bg-secondary text-secondary-foreground px-2 py-0.5 rounded-full"
                >
                  {email}
                  <button onClick={() => removeExtra(email)} className="hover:text-destructive" disabled={sending}>
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {preview && (
          <CustomerEmailPreview preview={{ ...preview, to: [...savedRecipients, ...extras] }} />
        )}

        {!preview && previewStatus && (
          <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">{previewStatus}</p>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => handleClose(false)} disabled={sending}>
            Cancel
          </Button>
          <Button onClick={handleConfirm} disabled={sending || savedRecipients.length === 0}>
            {sending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Send className="mr-2 h-4 w-4" />
            )}
            {savedRecipients.length + extras.length > 1
              ? `Send to ${savedRecipients.length + extras.length} addresses`
              : "Send to customer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

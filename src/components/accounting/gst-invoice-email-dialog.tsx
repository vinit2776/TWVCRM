"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Mail, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { SendPreviewPanel } from "@/components/shared/send-preview-panel";
import { readPreviewResponse, sendChannelsLabel, type SendPreview } from "@/lib/send-preview";
import { toastSendResult } from "@/lib/toast-send-result";
import { CommunicationSentDialog } from "@/components/communications/communication-sent-dialog";
import type { CommunicationLogEntry } from "@/types";
import { gstResendToRequest } from "@/lib/gst-resend";

interface GstInvoiceEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Exactly one of paymentId or statementId must be provided */
  paymentId?: string | null;
  statementId?: string | null;
  /** The statement's invoice is a PDF uploaded from Tally: send that, not an older CRM copy. */
  tallyUploaded?: boolean;
  contractNumber: string;
  company: string;
  leadEmail?: string;
  leadSecondaryEmail?: string;
  /** If provided, shows the "Also send via WhatsApp" checkbox */
  leadPhone?: string;
  onSuccess: () => void;
}

export function GstInvoiceEmailDialog({
  open,
  onOpenChange,
  paymentId,
  statementId,
  tallyUploaded = false,
  contractNumber,
  company,
  leadEmail,
  leadSecondaryEmail,
  leadPhone,
  onSuccess,
}: GstInvoiceEmailDialogProps) {
  const [selectedEmails, setSelectedEmails] = useState<Set<string>>(
    new Set([leadEmail, leadSecondaryEmail].filter(Boolean) as string[])
  );
  const [sending, setSending] = useState(false);
  const [sendWhatsApp, setSendWhatsApp] = useState(false);
  const [sentEntry, setSentEntry] = useState<CommunicationLogEntry | null>(null);
  const [showSentDialog, setShowSentDialog] = useState(false);

  const availableEmails = [leadEmail, leadSecondaryEmail].filter(Boolean) as string[];

  const recipients = Array.from(selectedEmails);
  const whatsApp = sendWhatsApp && !!leadPhone;
  const request = statementId
    ? gstResendToRequest(statementId, tallyUploaded ? "tally" : "crm", recipients, whatsApp)
    : { url: `/api/accounting/gst-invoices/${paymentId}/email`, body: { recipients, send_via_whatsapp: whatsApp } };
  const emailUrl = request.url;
  // One body for the preview and the send, so they can't differ.
  const sendBody = JSON.stringify(request.body);
  const nobodySelected = selectedEmails.size === 0;

  const [preview, setPreview] = useState<SendPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  useEffect(() => {
    if (!open || nobodySelected) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        const res = await fetch(emailUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...JSON.parse(sendBody), preview: true }),
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        const read = readPreviewResponse(res.status, json);
        setPreview(read.preview);
        setPreviewError(read.error);
      } catch {
        if (!cancelled) setPreviewError("network error");
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, nobodySelected, emailUrl, sendBody]);

  const toggleEmail = (email: string) => {
    setSelectedEmails((prev) => {
      const next = new Set(prev);
      if (next.has(email)) {
        next.delete(email);
      } else {
        next.add(email);
      }
      return next;
    });
  };

  const handleSend = async () => {
    if (selectedEmails.size === 0) {
      toast.error("Select at least one recipient");
      return;
    }

    setSending(true);
    try {
      const res = await fetch(emailUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: sendBody,
      });

      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to send email");
        return;
      }

      toastSendResult(json.warnings, sendWhatsApp && leadPhone ? "GST invoice sent by email and WhatsApp" : "GST invoice emailed");
      onSuccess();
      onOpenChange(false);
      if (json.commLogEntry) {
        setSentEntry(json.commLogEntry);
        setShowSentDialog(true);
      }
    } catch {
      toast.error("Network error");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Email GST Invoice</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <p className="text-sm text-muted-foreground">
              Send GST invoice for <strong>{contractNumber}</strong> ({company}) to:
            </p>
          </div>

          {availableEmails.length > 0 ? (
            <div className="space-y-3">
              {availableEmails.map((email) => (
                <div key={email} className="flex items-center gap-3">
                  <Checkbox
                    id={email}
                    checked={selectedEmails.has(email)}
                    onCheckedChange={() => toggleEmail(email)}
                  />
                  <Label htmlFor={email} className="text-sm font-normal cursor-pointer">
                    {email}
                    {email === leadEmail && (
                      <span className="text-muted-foreground ml-1">(primary)</span>
                    )}
                    {email === leadSecondaryEmail && email !== leadEmail && (
                      <span className="text-muted-foreground ml-1">(secondary)</span>
                    )}
                  </Label>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No email addresses found for this lead. Please add email addresses to the lead record.
            </p>
          )}
        </div>

        {leadPhone && (
          <div className="flex items-center gap-2.5 rounded-md border bg-muted/40 px-3 py-2.5">
            <Checkbox
              id="gst-send-whatsapp"
              checked={sendWhatsApp}
              onCheckedChange={(v) => setSendWhatsApp(!!v)}
            />
            <label htmlFor="gst-send-whatsapp" className="flex items-center gap-1.5 text-sm cursor-pointer select-none">
              <MessageCircle className="h-4 w-4 text-green-600" />
              Also send invoice via WhatsApp
              <span className="text-muted-foreground text-xs">({leadPhone})</span>
            </label>
          </div>
        )}

        {!nobodySelected && <SendPreviewPanel preview={preview} loading={previewLoading} error={previewError} />}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleSend}
            disabled={sending || nobodySelected || !!preview?.blocked}
          >
            {sending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Mail className="mr-2 h-4 w-4" />
            )}
            {preview && !nobodySelected ? sendChannelsLabel(preview) : "Send Invoice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <CommunicationSentDialog
      entry={sentEntry}
      open={showSentDialog}
      onOpenChange={setShowSentDialog}
    />
    </>
  );
}

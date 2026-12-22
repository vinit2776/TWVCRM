"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Loader2, Plus, X, Mail, AlertTriangle, SendHorizonal } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { ActionFactsStrip } from "@/components/click-confidence/action-tip";
import type { ClickAction } from "@/lib/click-confidence/actions";
import { SendPreviewPanel } from "@/components/shared/send-preview-panel";
import { sendChannelsLabel, type SendPreview } from "@/lib/send-preview";

interface EmailDocumentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentType: "proposal" | "invoice" | "contract";
  documentId: string;
  documentNumber: string;
  leadEmail?: string;
  /** If provided, shows the "Also send via WhatsApp" checkbox */
  leadPhone?: string;
  /** Saved CC addresses (e.g. lead.billing_emails) pre-filled alongside leadEmail;
   *  still editable/removable before send. */
  defaultCc?: string[];
  /** Renewal contracts can also attach the addendum — shows the attachment
   *  picker (Agreement / Addendum) instead of always sending both. */
  contractIsRenewal?: boolean;
  onGeneratePDF: () => string | Promise<string>; // Returns base64 string (sync or async)
  onSuccess?: () => void;
  /** What sending does, shown at the top so the dialog doubles as the check before the send. */
  facts?: ClickAction;
  /** A short summary of the email, shown only if the full preview can't load. */
  preview?: EmailPreview;
}

export interface EmailPreview {
  subject: string;
  /** Short lines of what the email says, as label/value rows. */
  lines: { label: string; value: string }[];
  attachment?: string;
  /** One sentence about a button or link in the email. */
  note?: string;
}

function initialRecipients(leadEmail?: string, defaultCc?: string[]): string[] {
  return Array.from(new Set([leadEmail, ...(defaultCc ?? [])].filter((e): e is string => !!e)));
}

export function EmailDocumentDialog({
  open,
  onOpenChange,
  documentType,
  documentId,
  documentNumber,
  leadEmail,
  leadPhone,
  defaultCc,
  contractIsRenewal,
  onGeneratePDF,
  onSuccess,
  facts,
  preview,
}: EmailDocumentDialogProps) {
  const [recipients, setRecipients] = useState<string[]>(
    initialRecipients(leadEmail, defaultCc)
  );
  const [newEmail, setNewEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sendWhatsApp, setSendWhatsApp] = useState(false);

  // Renewal contracts have a base agreement and an addendum — let the sender
  // pick either or both instead of always bundling both into one email.
  const showAttachmentPicker = documentType === "contract" && contractIsRenewal;
  const [sendAgreement, setSendAgreement] = useState(true);
  const [sendAddendum, setSendAddendum] = useState(true);
  const noAttachmentsSelected = showAttachmentPicker && !sendAgreement && !sendAddendum;

  // ── Deposit link failure state ─────────────────────────────────────────────
  // When the API returns 422 + deposit_link_failed, we switch to a warning
  // state inside the dialog. The user must explicitly confirm to override.
  const [depositLinkError, setDepositLinkError] = useState<string | null>(null);
  // Cached PDF blob so we don't regenerate on retry
  const [cachedPdfBlob, setCachedPdfBlob] = useState<Blob | null>(null);

  const apiPath =
    documentType === "proposal"
      ? `/api/proposals/${documentId}/email`
      : documentType === "contract"
        ? `/api/contracts/${documentId}/email`
        : `/api/invoices/${documentId}/email`;

  // ── What the customer will get ──────────────────────────────────────────────
  // The send route's own preview mode builds the email (and WhatsApp) with the
  // same code it sends with, and sends nothing. Refreshed when the recipients,
  // the WhatsApp box or the attachments change.
  const [sendPreview, setSendPreview] = useState<SendPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewKey = JSON.stringify([recipients, sendWhatsApp && !!leadPhone, sendAgreement, sendAddendum]);
  useEffect(() => {
    if (!open || recipients.length === 0 || noAttachmentsSelected) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        const fd = new FormData();
        fd.append("preview", "true");
        fd.append("recipients", JSON.stringify(recipients));
        if (sendWhatsApp && leadPhone) fd.append("send_via_whatsapp", "true");
        if (showAttachmentPicker) {
          fd.append("send_agreement", String(sendAgreement));
          fd.append("send_addendum", String(sendAddendum));
        }
        const res = await fetch(apiPath, { method: "POST", body: fd });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (res.ok && json?.preview) {
          setSendPreview(json.preview);
          setPreviewError(null);
        } else {
          setPreviewError(json?.error || `HTTP ${res.status}`);
        }
      } catch {
        if (!cancelled) setPreviewError("network error");
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
    // previewKey stands in for recipients, the WhatsApp box and the attachment picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, previewKey, apiPath]);

  const addRecipient = () => {
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error("Please enter a valid email address");
      return;
    }
    if (recipients.includes(email)) {
      toast.error("This email is already added");
      return;
    }
    setRecipients([...recipients, email]);
    setNewEmail("");
  };

  const removeRecipient = (email: string) => {
    setRecipients(recipients.filter((r) => r !== email));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addRecipient();
    }
  };

  // Core send function — forceSendWithoutLink bypasses the deposit-link guard
  const doSend = async (forceSendWithoutLink = false) => {
    if (recipients.length === 0) {
      toast.error("Please add at least one recipient");
      return;
    }
    if (noAttachmentsSelected) {
      toast.error("Select at least one document to send");
      return;
    }

    // Renewal contracts: the agreement PDF is only needed when it's actually
    // being sent — skip generating it if the sender only wants the addendum.
    const needsAgreementPdf = !showAttachmentPicker || sendAgreement;

    setSending(true);

    try {
      // Generate PDF (use cached blob if retrying after a deposit-link failure)
      let pdfBlob: Blob | null = null;
      if (needsAgreementPdf) {
        if (cachedPdfBlob && forceSendWithoutLink) {
          pdfBlob = cachedPdfBlob;
        } else {
          const pdfBase64 = await Promise.resolve(onGeneratePDF());
          const byteChars = atob(pdfBase64);
          const byteArray = new Uint8Array(byteChars.length);
          for (let i = 0; i < byteChars.length; i++) byteArray[i] = byteChars.charCodeAt(i);
          pdfBlob = new Blob([byteArray], { type: "application/pdf" });
          setCachedPdfBlob(pdfBlob);
        }
      }

      const formData = new FormData();
      formData.append("recipients", JSON.stringify(recipients));
      if (pdfBlob) {
        formData.append("pdf", pdfBlob, "document.pdf");
      }
      if (showAttachmentPicker) {
        formData.append("send_agreement", String(sendAgreement));
        formData.append("send_addendum", String(sendAddendum));
      }
      if (forceSendWithoutLink) {
        formData.append("force_send_without_link", "true");
      }
      if (sendWhatsApp && leadPhone) {
        formData.append("send_via_whatsapp", "true");
      }

      const res = await fetch(apiPath, { method: "POST", body: formData });

      if (res.ok) {
        const docLabel = showAttachmentPicker
          ? sendAgreement && sendAddendum
            ? "Agreement + Addendum"
            : sendAgreement
              ? "Agreement"
              : "Addendum"
          : documentType === "proposal" ? "Proposal" : documentType === "contract" ? "Agreement" : "Invoice";
        toast.success(`${docLabel} sent to ${recipients.length} recipient${recipients.length > 1 ? "s" : ""}`);
        setDepositLinkError(null);
        setCachedPdfBlob(null);
        onOpenChange(false);
        onSuccess?.();
        return;
      }

      const err = await res.json().catch(() => null);

      // 422 = deposit link creation failed — switch to warning state, don't close dialog
      if (res.status === 422 && err?.deposit_link_failed) {
        setDepositLinkError(err.razorpay_error || err.error || "Unknown Razorpay error");
        return;
      }

      toast.error(err?.error || "Failed to send email");
    } catch {
      toast.error("Failed to generate PDF or send email");
    } finally {
      setSending(false);
    }
  };

  const handleSend = () => doSend(false);
  const handleForceOverride = () => doSend(true);

  // Reset state when dialog opens/closes
  const handleOpenChange = (isOpen: boolean) => {
    if (isOpen) {
      setRecipients(initialRecipients(leadEmail, defaultCc));
      setNewEmail("");
      setDepositLinkError(null);
      setCachedPdfBlob(null);
      setSendWhatsApp(false);
      setSendAgreement(true);
      setSendAddendum(true);
      setSendPreview(null);
      setPreviewError(null);
    }
    onOpenChange(isOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5" />
            Email {documentType === "proposal" ? "Proposal" : documentType === "contract" ? "Agreement" : "Invoice"}
          </DialogTitle>
          <p className="text-sm text-muted-foreground">{documentNumber}</p>
        </DialogHeader>
        {facts && <ActionFactsStrip action={facts} />}
        {preview && previewError && !depositLinkError && (
          <div className="space-y-1.5 rounded-md border bg-slate-50 p-3 text-sm">
            <p className="text-muted-foreground text-xs font-medium uppercase tracking-wide">What the customer receives</p>
            <p className="font-medium">{preview.subject}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              {preview.lines.map((l) => (
                <div key={l.label} className="contents"><dt className="text-muted-foreground">{l.label}</dt><dd>{l.value}</dd></div>
              ))}
            </dl>
            {preview.attachment && <p className="text-xs"><span className="text-muted-foreground">Attached: </span>{preview.attachment}</p>}
            {preview.note && <p className="text-muted-foreground text-xs">{preview.note}</p>}
          </div>
        )}

        {/* ── Deposit link failure warning ── */}
        {depositLinkError ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-amber-900">
                    Security deposit payment link could not be created
                  </p>
                  <p className="text-xs text-amber-700 mt-1">
                    {depositLinkError}
                  </p>
                </div>
              </div>
              <p className="text-xs text-amber-800 bg-amber-100 rounded p-2 mt-2">
                The customer will receive the proposal PDF and bank transfer details, but <strong>no Razorpay payment button</strong>. You will need to send the payment link separately after fixing the issue.
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <Button
                variant="outline"
                className="w-full border-amber-300 text-amber-900 hover:bg-amber-50"
                onClick={handleForceOverride}
                disabled={sending}
              >
                {sending
                  ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Sending…</>
                  : <><SendHorizonal className="mr-2 h-4 w-4" />Send anyway (without payment link)</>}
              </Button>
              <Button
                variant="ghost"
                className="w-full"
                onClick={() => { setDepositLinkError(null); setSending(false); }}
                disabled={sending}
              >
                Cancel — fix the issue first
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Recipients */}
            <div className="space-y-2">
              <Label>Send to</Label>

              {recipients.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {recipients.map((email, idx) => {
                    const isPrimary = idx === 0;
                    return (
                      <Badge
                        key={email}
                        variant="secondary"
                        className={`flex items-center gap-1 px-2 py-1 ${isPrimary ? "bg-primary/10 text-primary border border-primary/20" : "bg-muted text-muted-foreground"}`}
                      >
                        <span className={`text-[10px] font-bold uppercase mr-0.5 ${isPrimary ? "text-primary" : "text-muted-foreground"}`}>
                          {isPrimary ? "To" : "CC"}
                        </span>
                        {email}
                        <button
                          type="button"
                          onClick={() => removeRecipient(email)}
                          className="ml-1 rounded-full hover:bg-muted p-0.5"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    );
                  })}
                </div>
              )}

              <div className="flex gap-2">
                <Input
                  placeholder={recipients.length === 0 ? "Customer's email address (To)..." : "Add a CC (optional)..."}
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  onKeyDown={handleKeyDown}
                  type="email"
                />
                <Button type="button" variant="outline" size="icon" onClick={addRecipient}>
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
              {recipients.length === 0 && (
                <p className="text-xs text-amber-700">No email is on file for the customer. Type the address the invoice should go to.</p>
              )}
              <p className="text-xs text-muted-foreground">
                First recipient is <strong>To</strong>. Additional recipients are added as <strong>CC</strong>.
              </p>
            </div>

            {/* Attachment picker — renewal contracts only; choose agreement, addendum, or both */}
            {showAttachmentPicker && (
              <div className="space-y-2 rounded-md border bg-muted/40 px-3 py-2.5">
                <Label className="text-xs text-muted-foreground">Attachments</Label>
                <div className="flex items-center gap-2.5">
                  <Checkbox
                    id="send-agreement"
                    checked={sendAgreement}
                    onCheckedChange={(v) => setSendAgreement(!!v)}
                  />
                  <label htmlFor="send-agreement" className="text-sm cursor-pointer select-none">
                    Membership Agreement
                  </label>
                </div>
                <div className="flex items-center gap-2.5">
                  <Checkbox
                    id="send-addendum"
                    checked={sendAddendum}
                    onCheckedChange={(v) => setSendAddendum(!!v)}
                  />
                  <label htmlFor="send-addendum" className="text-sm cursor-pointer select-none">
                    Renewal Addendum
                  </label>
                </div>
                {noAttachmentsSelected && (
                  <p className="text-xs text-destructive">Select at least one document to send.</p>
                )}
              </div>
            )}

            {/* WhatsApp opt-in — only shown when phone is available */}
            {leadPhone && (
              <div className="flex items-center gap-2.5 rounded-md border bg-muted/40 px-3 py-2.5">
                <Checkbox
                  id="send-whatsapp"
                  checked={sendWhatsApp}
                  onCheckedChange={(v) => setSendWhatsApp(!!v)}
                />
                <label htmlFor="send-whatsapp" className="flex items-center gap-1.5 text-sm cursor-pointer select-none">
                  <MessageCircle className="h-4 w-4 text-green-600" />
                  Also send PDF via WhatsApp
                  <span className="text-muted-foreground text-xs">({leadPhone})</span>
                </label>
              </div>
            )}

            {recipients.length > 0 && !noAttachmentsSelected && (
              <SendPreviewPanel preview={sendPreview} loading={previewLoading} error={previewError} />
            )}

            {/* Actions */}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button onClick={handleSend} disabled={sending || recipients.length === 0 || noAttachmentsSelected}>
                {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {sending
                  ? "Sending..."
                  : sendPreview
                    ? sendChannelsLabel(sendPreview)
                    : `Send to ${recipients.length} recipient${recipients.length !== 1 ? "s" : ""}`}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

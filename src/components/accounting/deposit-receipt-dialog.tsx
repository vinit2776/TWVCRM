"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { depositReceiptFileName } from "@/lib/deposit-receipt-email";
import { formatCurrency } from "@/lib/utils";
import type { DepositInboxRow } from "@/types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Choice = "save" | "send";

/**
 * "upload": attach the Tally receipt, then save only or save and email it.
 * "email": send a receipt that is already on file.
 * The customer gets nothing until the sender has seen the message and confirmed.
 */
export function DepositReceiptDialog({ row, mode, onClose, onDone }: {
  row: DepositInboxRow; mode: "upload" | "email"; onClose: () => void; onDone: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [choice, setChoice] = useState<Choice | null>(mode === "email" ? "send" : null);
  // null until the first preview fills it from the customer's record.
  const [to, setTo] = useState<string | null>(null);
  const [subject, setSubject] = useState<string | null>(null);
  const [cc, setCc] = useState<string[]>([]);
  const [ccInput, setCcInput] = useState("");
  const [ccError, setCcError] = useState<string | null>(null);
  const [toError, setToError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [html, setHtml] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ to: string; cc: string[] } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const base = `/api/accounting/inbox/deposits/${row.kind}/${row.id}`;
  const sending = choice === "send";

  const fileName = mode === "upload" ? file?.name ?? "" : row.proof_path?.split("?")[0] ?? "";
  const attachmentName = depositReceiptFileName({
    kind: row.kind, customerName: "", amount: null, paidAt: null, reference: null,
    proposalNumber: row.proposal_number ?? null, contractNumber: row.contract_number ?? null,
  }, fileName || "receipt.pdf");

  useEffect(() => {
    if (!sending) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${base}/email`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preview: true, note }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Preview failed");
        if (cancelled) return;
        setHtml(json.data.html);
        setTo((v) => v ?? json.data.to);
        setSubject((v) => v ?? json.data.subject);
        setPreviewError(null);
      } catch (e) {
        if (!cancelled) { setHtml(null); setPreviewError(e instanceof Error ? e.message : "Preview failed"); }
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [sending, note, base]);

  /** The CC list including anything still typed in the box, or null if that isn't an address. */
  function takeCc(): string[] | null {
    const value = ccInput.trim();
    if (!value) return cc;
    if (!EMAIL_RE.test(value)) { setCcError("That is not a full email address."); return null; }
    const next = cc.includes(value) ? cc : [...cc, value];
    setCc(next);
    setCcInput("");
    setCcError(null);
    return next;
  }

  function review() {
    const address = (to ?? "").trim();
    if (!EMAIL_RE.test(address)) { setToError("Enter a full email address."); return; }
    setToError(null);
    const list = takeCc();
    if (list) setConfirming({ to: address, cc: list });
  }

  async function upload() {
    if (!file) throw new Error("Choose the Tally receipt PDF first");
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${base}/account`, { method: "POST", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Upload failed");
  }

  async function email(address: string, list: string[]) {
    const res = await fetch(`${base}/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: address, cc: list, subject: subject ?? undefined, note }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "The email could not be sent");
  }

  async function finish(send: { to: string; cc: string[] } | null) {
    setSubmitting(true);
    let saved = false;
    try {
      if (mode === "upload") { await upload(); saved = true; }
      if (send) await email(send.to, send.cc);
      toast.success(send ? "Receipt emailed to the customer" : "Deposit accounted. Nothing was sent.");
      onDone();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Something went wrong";
      if (saved) {
        toast.error(`Receipt saved, but not emailed: ${message}. You can send it from the Accounted list.`);
        onDone();
      } else {
        toast.error(message);
        setConfirming(null);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const button = mode === "upload" && !file
    ? "Choose a file first"
    : !choice
      ? "Now choose: save only, or email"
      : sending ? "Review and send…" : "Save (send nothing)";
  const ready = !!choice && (mode === "email" || !!file) && !(sending && html === null);

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{mode === "upload" ? "Upload Tally Receipt" : "Email receipt"}</DialogTitle>
            <DialogDescription>
              {row.party_name} · {row.amount == null ? "amount not on file" : formatCurrency(row.amount)}
            </DialogDescription>
          </DialogHeader>

          {mode === "upload" && (
            <>
              <div className="space-y-2">
                <Label>Tally receipt / voucher PDF</Label>
                <input
                  type="file"
                  accept="application/pdf,image/*"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="block w-full text-sm border rounded-md p-2"
                />
              </div>
              {file && (
                <div className="space-y-2" role="radiogroup" aria-label="What to do with the receipt">
                  {([
                    ["save", "Save only", "Nothing is sent. You can send it later."],
                    ["send", "Save and email the receipt", "You check the email first. Nothing goes until you confirm."],
                  ] as const).map(([value, title, hint]) => (
                    <label
                      key={value}
                      className={`flex cursor-pointer gap-2.5 rounded-md border p-2.5 ${choice === value ? "border-primary bg-primary/5" : ""}`}
                    >
                      <input type="radio" name="receipt-choice" className="mt-1" checked={choice === value} onChange={() => setChoice(value)} />
                      <span>
                        <span className="block text-sm font-medium">{title}</span>
                        <span className="block text-xs text-muted-foreground">{hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}

          {sending && (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="receipt-to">To</Label>
                <Input id="receipt-to" type="email" value={to ?? ""} onChange={(e) => { setTo(e.target.value); setToError(null); }} />
                {toError && <p className="text-xs text-destructive">{toError}</p>}
              </div>
              <div className="space-y-1">
                <Label htmlFor="receipt-cc">CC</Label>
                {cc.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {cc.map((address) => (
                      <span key={address} className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-xs">
                        {address}
                        <button type="button" aria-label={`Remove ${address}`} onClick={() => setCc(cc.filter((a) => a !== address))}>
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <Input
                    id="receipt-cc"
                    type="email"
                    placeholder="Add an email and press Enter"
                    value={ccInput}
                    onChange={(e) => { setCcInput(e.target.value); setCcError(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); takeCc(); } }}
                  />
                  <Button type="button" variant="outline" onClick={() => takeCc()}>Add</Button>
                </div>
                {ccError && <p className="text-xs text-destructive">{ccError}</p>}
              </div>
              <div className="space-y-1">
                <Label htmlFor="receipt-subject">Subject</Label>
                <Input id="receipt-subject" value={subject ?? ""} onChange={(e) => setSubject(e.target.value)} />
              </div>
              {previewError ? (
                <p className="text-xs text-destructive">The email couldn&apos;t be loaded ({previewError}), so it can&apos;t be sent yet.</p>
              ) : html === null ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading what the customer will receive…
                </p>
              ) : (
                <iframe title="Email preview" srcDoc={html} sandbox="" className="h-72 w-full rounded border bg-white" />
              )}
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <Paperclip className="h-3 w-3" /> {attachmentName} (the receipt you uploaded)
              </p>
              <div className="space-y-1">
                <Label htmlFor="receipt-note">Note</Label>
                <Textarea id="receipt-note" rows={2} maxLength={1000} placeholder="Optional line added to the email" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
            <Button onClick={() => (sending ? review() : finish(null))} disabled={submitting || !ready}>
              {submitting && !confirming ? <Loader2 className="h-4 w-4 animate-spin" /> : button}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {confirming && (
        <Dialog open onOpenChange={(open) => !open && !submitting && setConfirming(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Send this email now?</DialogTitle>
              <DialogDescription>A sent email cannot be taken back.</DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-3 text-sm">
              <dt className="text-muted-foreground">To</dt><dd className="break-all">{confirming.to}</dd>
              <dt className="text-muted-foreground">CC</dt><dd className="break-all">{confirming.cc.join(", ") || "nobody"}</dd>
              <dt className="text-muted-foreground">Attached</dt><dd className="break-all">{attachmentName}</dd>
            </dl>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirming(null)} disabled={submitting}>Go back</Button>
              <Button onClick={() => finish(confirming)} disabled={submitting}>
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Yes, send"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

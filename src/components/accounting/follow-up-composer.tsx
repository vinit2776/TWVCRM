"use client";

/**
 * Write a payment follow-up inside the receivables panel: pick a template,
 * edit it, choose who gets it and what is attached, then send.
 */

import { useState } from "react";
import { ArrowLeft, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { draftFollowUp, FOLLOW_UP_TEMPLATES, MAX_FOLLOW_UP_ATTACHMENTS, type FollowUpTemplate } from "@/lib/follow-up-email";
import { soaFyOptions } from "@/lib/statement-of-account";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { PanelCustomer } from "@/components/accounting/customer-panel";

const SELECT = "h-10 w-full rounded-md border border-input bg-background px-3 text-base sm:text-sm";
const HEADING = "mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground";

export function FollowUpComposer({
  customer,
  contactName,
  initialTemplate = "general",
  promise,
  onBack,
  onSent,
}: {
  customer: PanelCustomer;
  contactName: string;
  initialTemplate?: FollowUpTemplate;
  promise?: { date: string; amount: number };
  onBack: () => void;
  onSent: () => Promise<unknown> | void;
}) {
  const chaseable = customer.invoices.filter((i) => i.chaseable);
  const addresses = Array.from(
    new Set(
      [...customer.billingEmails, customer.primaryEmail, ...customer.contacts.map((c) => c.email)]
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
  // Billing emails are where invoices go; without any, the customer's main address.
  const preset = customer.billingEmails.length
    ? [...customer.billingEmails, customer.primaryEmail]
    : [customer.primaryEmail || addresses[0]];

  const fyOptions = soaFyOptions();
  const [template, setTemplate] = useState<FollowUpTemplate>(initialTemplate);
  const [to, setTo] = useState<string[]>(() => Array.from(new Set(preset.filter(Boolean).map((e) => e!.trim().toLowerCase()))));
  const [cc, setCc] = useState("");
  const [picked, setPicked] = useState<string[]>(() => chaseable.map((i) => i.id));
  const [unattached, setUnattached] = useState<string[]>([]);
  const [soa, setSoa] = useState(false);
  const [fy, setFy] = useState(() => Number(fyOptions[0].from.slice(0, 4)));
  const [promiseDate] = useState(() => promise?.date ?? new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10));
  const [sending, setSending] = useState(false);

  const selected = chaseable.filter((i) => picked.includes(i.id));
  const total = selected.reduce((s, i) => s + i.balance, 0);
  const attachIds = selected.filter((i) => i.pdfHref && !unattached.includes(i.id)).map((i) => i.id);

  const draft = (key: FollowUpTemplate, ids: string[]) => {
    const list = chaseable.filter((i) => ids.includes(i.id));
    return draftFollowUp(key, {
      name: contactName || customer.name,
      amount: key === "promise" && promise ? promise.amount : list.reduce((s, i) => s + i.balance, 0),
      reference: list[0]?.reference ?? customer.name,
      promiseDate,
    });
  };
  const [text, setText] = useState(() => draft(initialTemplate, chaseable.map((i) => i.id)));
  const [edited, setEdited] = useState(false);

  function chooseTemplate(key: FollowUpTemplate) {
    if (edited && !window.confirm("Replace your edited message with this template?")) return;
    setTemplate(key);
    setText(draft(key, picked));
    setEdited(false);
  }

  function toggleInvoice(id: string) {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    setPicked(next);
    // An untouched draft follows the amount; an edited one is left as typed.
    if (!edited) setText(draft(template, next));
  }

  const flip = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const statementAvailable = !!customer.leadId;
  const fileCount = attachIds.length + (soa ? 1 : 0);
  const tooMany = attachIds.length > MAX_FOLLOW_UP_ATTACHMENTS;
  const canSend = !sending && to.length > 0 && selected.length > 0 && !tooMany && !!text.subject.trim() && !!text.body.trim();

  async function submit() {
    setSending(true);
    try {
      const res = await fetch("/api/accounting/receivables/follow-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          statementIds: picked,
          to,
          cc,
          subject: text.subject,
          body: text.body,
          attachIds,
          statementFy: soa && statementAvailable ? fy : null,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not send the email");
      toast.success(`Email sent to ${to.join(", ")}`);
      await onSent();
      onBack();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send the email");
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <Button variant="outline" size="sm" className="min-h-10" onClick={onBack} disabled={sending}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Back
        </Button>
        <div className="min-w-0">
          <div className="text-sm font-semibold">Follow-up email</div>
          <div className="truncate text-xs text-muted-foreground">{customer.name}</div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 space-y-4">
        <label className="block text-sm">
          <span className={`block ${HEADING}`}>Template</span>
          <select className={SELECT} value={template} onChange={(e) => chooseTemplate(e.target.value as FollowUpTemplate)}>
            {Object.entries(FOLLOW_UP_TEMPLATES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>

        <section>
          <h3 className={HEADING}>To</h3>
          {addresses.length === 0 && <p className="text-sm text-red-600">No email on file. Go back and add a billing email.</p>}
          <div className="space-y-1">
            {addresses.map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm break-all min-h-8">
                <input type="checkbox" checked={to.includes(a)} onChange={() => setTo(flip(to, a))} />
                {a}
                {customer.billingEmails.some((b) => b.toLowerCase() === a) && <span className="shrink-0 rounded-full bg-emerald-50 px-2 text-[10px] text-emerald-700">billing</span>}
              </label>
            ))}
          </div>
          <Input className="mt-2" aria-label="CC" placeholder="CC (comma separated)" autoCapitalize="off" value={cc} onChange={(e) => setCc(e.target.value)} />
        </section>

        <section className="space-y-2">
          <h3 className={HEADING}>Message</h3>
          <Input aria-label="Subject" value={text.subject} onChange={(e) => { setText({ ...text, subject: e.target.value }); setEdited(true); }} />
          <Textarea aria-label="Message" rows={11} className="text-base sm:text-sm" value={text.body} onChange={(e) => { setText({ ...text, body: e.target.value }); setEdited(true); }} />
          {edited && (
            <button type="button" className="text-xs font-semibold text-teal-700" onClick={() => { setText(draft(template, picked)); setEdited(false); }}>
              Restore draft
            </button>
          )}
        </section>

        <section className="rounded-lg border border-dashed p-3">
          <h3 className={HEADING}>Added below your message (from the books)</h3>
          {chaseable.map((i) => (
            <label key={i.id} className="flex items-start gap-2 py-1 text-sm">
              <input type="checkbox" className="mt-1" checked={picked.includes(i.id)} onChange={() => toggleInvoice(i.id)} />
              <span className="min-w-0 flex-1 break-all">
                {i.number} <span className="text-xs text-muted-foreground">due {i.dueDate ? formatDate(i.dueDate) : "—"}</span>
              </span>
              <span className="whitespace-nowrap font-semibold">{formatCurrency(i.balance)}</span>
            </label>
          ))}
          <div className="mt-1 flex justify-between border-t pt-1 text-sm font-bold"><span>Total</span><span>{formatCurrency(total)}</span></div>
          <p className="mt-1 text-xs text-muted-foreground">Pay links are added where an invoice has one.</p>
        </section>

        <section className="rounded-lg border p-3">
          <h3 className={HEADING}>Attachments</h3>
          {selected.map((i) => (
            <div key={i.id} className="flex items-center gap-2 py-1 text-sm">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input type="checkbox" disabled={!i.pdfHref} checked={attachIds.includes(i.id)} onChange={() => setUnattached(flip(unattached, i.id))} />
                <span className="break-all">{i.number}{!i.pdfHref && <span className="text-xs text-muted-foreground"> (GST invoice pending)</span>}</span>
              </label>
              {i.pdfHref && <a href={i.pdfHref} target="_blank" rel="noreferrer" className="text-xs font-semibold text-teal-700">View</a>}
            </div>
          ))}
          {statementAvailable && (
            <div className="mt-1 flex flex-wrap items-center gap-2 border-t pt-2 text-sm">
              <label className="flex flex-1 items-center gap-2">
                <input type="checkbox" checked={soa} onChange={(e) => setSoa(e.target.checked)} />
                Statement of account
              </label>
              <select aria-label="Financial year" className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={fy} onChange={(e) => setFy(Number(e.target.value))}>
                {fyOptions.map((o) => <option key={o.from} value={Number(o.from.slice(0, 4))}>{o.label}</option>)}
              </select>
              {customer.statementEndpoint && <a href={`${customer.statementEndpoint}?fy=${fy}`} className="text-xs font-semibold text-teal-700">View</a>}
            </div>
          )}
          {tooMany && <p className="mt-1 text-xs text-red-600">Attach at most {MAX_FOLLOW_UP_ATTACHMENTS} invoices. Untick some.</p>}
        </section>
      </div>

      <div className="flex items-center justify-between gap-3 border-t px-4 py-3">
        <span className="text-xs text-muted-foreground">
          {to.length} recipient{to.length === 1 ? "" : "s"} · {fileCount} attachment{fileCount === 1 ? "" : "s"}
        </span>
        <Button onClick={submit} disabled={!canSend} className="min-h-10 bg-teal-700 hover:bg-teal-800">
          {sending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />} Send email
        </Button>
      </div>
    </>
  );
}

"use client";

/** The "Log call" tab: who was spoken to, what happened and what comes next. */

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CALL_OUTCOMES, CALL_OUTCOME_HINTS, type CallOutcome } from "@/lib/collection-calls";
import { todayIST } from "@/lib/accounts-queue";
import { formatCurrency } from "@/lib/utils";
import type { PanelCustomer } from "@/components/accounting/customer-panel";

const SOMEONE_ELSE = "__new";
const plusDays = (n: number) => todayIST(new Date(Date.now() + n * 86_400_000));
const chip = (on: boolean) =>
  `min-h-10 rounded-full border px-3 text-sm ${on ? "border-teal-700 bg-teal-700 text-white" : "bg-background hover:bg-muted"}`;

export function CallLogForm({
  customer,
  defaultKey,
  canEmail,
  onSaved,
}: {
  customer: PanelCustomer;
  /** The person the panel suggests calling. */
  defaultKey: string | undefined;
  canEmail: boolean;
  onSaved: (
    outcome: CallOutcome,
    draftEmail: boolean,
    /** What was promised on the call, so the email repeats it. */
    promise?: { date: string; amount: number },
  ) => Promise<unknown> | void;
}) {
  const invoices = customer.invoices;
  const [who, setWho] = useState(defaultKey ?? SOMEONE_ELSE);
  const [person, setPerson] = useState({ name: "", phone: "", email: "", save: true });
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [notes, setNotes] = useState("");
  const [picked, setPicked] = useState(() => invoices.map((i) => i.id));
  const [promisedDate, setPromisedDate] = useState("");
  const [amount, setAmount] = useState("");
  const [nextDate, setNextDate] = useState("");
  const [draftEmail, setDraftEmail] = useState(false);
  const [busy, setBusy] = useState(false);

  const contact = customer.contacts.find((c) => c.key === who);
  const isNew = who === SOMEONE_ELSE;
  const total = invoices.filter((i) => picked.includes(i.id)).reduce((s, i) => s + i.balance, 0);
  const name = isNew ? person.name.trim() : contact?.name ?? "";
  const ready =
    !!name && !!outcome && picked.length > 0 &&
    (outcome !== "promise" || !!promisedDate) &&
    (outcome !== "callback" || !!nextDate);

  function chooseOutcome(key: CallOutcome) {
    setOutcome(key);
    // Nobody answering usually means trying again tomorrow.
    setNextDate(key === "noanswer" ? plusDays(1) : "");
  }

  async function submit() {
    if (!ready || !outcome) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/receivables/calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          statementIds: picked,
          contactName: name,
          contactPhone: (isNew ? person.phone : contact?.phone) || undefined,
          outcome,
          notes: notes || undefined,
          promisedDate: outcome === "promise" ? promisedDate : undefined,
          promisedAmount: outcome === "promise" ? Number(amount) || total : undefined,
          nextCallDate: outcome !== "promise" && nextDate ? nextDate : undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not save the call");

      // Saved after the call, so a contact problem never loses what was said.
      const email = person.email.trim().toLowerCase();
      if (isNew && person.save && customer.leadId && (person.phone.trim() || email)) {
        const saved = await fetch(`/api/leads/${customer.leadId}/contacts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ full_name: name, mobile: person.phone.trim(), email, contact_role: "finance" }),
        });
        if (!saved.ok) toast.error("The call is saved, but the new contact is not. Add it on the Contacts tab.");
      }
      toast.success("Call logged");
      await onSaved(outcome, draftEmail, outcome === "promise" ? { date: promisedDate, amount: Number(amount) || total } : undefined);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the call");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <fieldset>
        <legend className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">Spoke to</legend>
        <div className="flex flex-wrap gap-1.5">
          {customer.contacts.map((c) => (
            <button key={c.key} type="button" aria-pressed={who === c.key} className={chip(who === c.key)} onClick={() => setWho(c.key)}>
              {c.name}
            </button>
          ))}
          <button type="button" aria-pressed={isNew} className={chip(isNew)} onClick={() => setWho(SOMEONE_ELSE)}>+ Someone else</button>
        </div>
        {isNew && (
          <div className="mt-2 space-y-2 rounded-lg border p-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input aria-label="Name" placeholder="Name" value={person.name} onChange={(e) => setPerson({ ...person, name: e.target.value })} />
              <Input type="tel" inputMode="tel" aria-label="Number reached" placeholder="Number reached" value={person.phone} onChange={(e) => setPerson({ ...person, phone: e.target.value })} />
              {customer.leadId && (
                <Input type="email" inputMode="email" autoCapitalize="off" aria-label="Email" placeholder="Email (optional)" className="sm:col-span-2" value={person.email} onChange={(e) => setPerson({ ...person, email: e.target.value })} />
              )}
            </div>
            {customer.leadId && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={person.save} onChange={(e) => setPerson({ ...person, save: e.target.checked })} />
                Save to contacts
              </label>
            )}
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">What happened</legend>
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(CALL_OUTCOMES) as CallOutcome[]).map((k) => (
            <button key={k} type="button" aria-pressed={outcome === k} className={chip(outcome === k)} onClick={() => chooseOutcome(k)}>
              {CALL_OUTCOMES[k]}
            </button>
          ))}
        </div>
        {outcome && CALL_OUTCOME_HINTS[outcome] && <p className="mt-1.5 text-xs text-amber-700">{CALL_OUTCOME_HINTS[outcome]}</p>}
      </fieldset>

      {outcome === "promise" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-sm">Will pay by
            <Input type="date" min={plusDays(0)} value={promisedDate} onChange={(e) => setPromisedDate(e.target.value)} />
          </label>
          <label className="text-sm">Amount
            <Input type="number" inputMode="decimal" min="1" step="any" placeholder={String(total)} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
        </div>
      )}
      {outcome && outcome !== "promise" && (
        <label className="block text-sm">Call again on{outcome === "callback" ? "" : " (optional)"}
          <Input type="date" min={plusDays(0)} value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
        </label>
      )}

      <label className="block text-sm">Notes
        <Textarea rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What they said" className="text-base sm:text-sm" />
      </label>

      {invoices.length > 1 && (
        <fieldset>
          <legend className="mb-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">About which invoices</legend>
          {invoices.map((i) => (
            <label key={i.id} className="flex min-h-9 items-center gap-2 text-sm">
              <input type="checkbox" checked={picked.includes(i.id)} onChange={() => setPicked(picked.includes(i.id) ? picked.filter((x) => x !== i.id) : [...picked, i.id])} />
              <span className="min-w-0 flex-1 break-all">{i.number}</span>
              <span className="whitespace-nowrap">{formatCurrency(i.balance)}</span>
            </label>
          ))}
        </fieldset>
      )}

      {canEmail && invoices.some((i) => i.chaseable) && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={draftEmail} onChange={(e) => setDraftEmail(e.target.checked)} />
          Also draft a follow-up email
        </label>
      )}

      <Button type="submit" disabled={busy || !ready} className="min-h-10 w-full bg-teal-700 hover:bg-teal-800">
        {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save call
      </Button>
    </form>
  );
}

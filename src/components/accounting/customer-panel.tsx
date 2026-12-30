"use client";

/**
 * The receivables customer panel: who to call, where invoices go and what is
 * open, for one customer across all their contracts.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FileDown, Loader2, Mail, MessageCircle, Phone, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FollowUpComposer } from "@/components/accounting/follow-up-composer";
import { CallLogForm } from "@/components/accounting/call-log-form";
import { CallHistory } from "@/components/accounting/call-history";
import { CustomerIssues } from "@/components/accounting/customer-issues";
import type { IssueContext } from "@/lib/collection-issues";
import type { FollowUpTemplate } from "@/lib/follow-up-email";
import type { CallOutcome } from "@/lib/collection-calls";
import { StatementOfAccountButton } from "@/components/leads/statement-of-account-button";
import { bestContact, whatsappUrl, type PartyContact } from "@/lib/receivable-contacts";
import { formatCurrency, formatDate } from "@/lib/utils";

export interface PanelInvoice {
  id: string;
  number: string;
  reference: string;
  href: string;
  dueDate: string | null;
  daysOverdue: number | null;
  balance: number;
  /** Null when there is no document yet (GST invoice pending). */
  pdfHref: string | null;
  /** False when it must not be chased, e.g. cancellation requested. */
  chaseable: boolean;
}

export interface PanelCustomer {
  key: string;
  name: string;
  href: string;
  /** Set when the customer is a lead, so contacts and billing emails can be edited. */
  leadId: string | null;
  primaryEmail: string;
  billingEmails: string[];
  contacts: PartyContact[];
  invoices: PanelInvoice[];
  statementEndpoint: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ["finance", "primary", "signatory", "escalation", "occupant", "it", "general"] as const;
const roleLabel = (r: string) => (r === "it" ? "IT" : r.charAt(0).toUpperCase() + r.slice(1));
const TEMPLATE_FOR: Partial<Record<CallOutcome, FollowUpTemplate>> = {
  promise: "promise", callback: "callback", noanswer: "noanswer", dispute: "dispute", service: "service",
};
const emptyForm = { name: "", phone: "", email: "", role: "finance", bill: false };

async function send(url: string, method: "POST" | "PATCH", body: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    throw new Error(json?.error || "Could not save");
  }
}

export function CustomerPanel({
  customer,
  canEmail,
  canLogCalls,
  onClose,
  onChanged,
}: {
  customer: PanelCustomer | null;
  canEmail: boolean;
  /** False until the call log table exists. */
  canLogCalls: boolean;
  onClose: () => void;
  onChanged: () => Promise<unknown> | void;
}) {
  return (
    <Sheet open={!!customer} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="right"
        aria-describedby={undefined}
        className="flex w-full flex-col overflow-hidden p-0 sm:max-w-xl [&>button]:hidden"
      >
        {/* Keyed so half-typed input never carries over to another customer. */}
        {customer && <PanelBody key={customer.key} customer={customer} canEmail={canEmail} canLogCalls={canLogCalls} onClose={onClose} onChanged={onChanged} />}
      </SheetContent>
    </Sheet>
  );
}

function PanelBody({
  customer,
  canEmail,
  canLogCalls,
  onClose,
  onChanged,
}: {
  customer: PanelCustomer;
  canEmail: boolean;
  canLogCalls: boolean;
  onClose: () => void;
  onChanged: () => Promise<unknown> | void;
}) {
  const [tab, setTab] = useState(canLogCalls ? "log" : "contacts");
  const [composing, setComposing] = useState(false);
  const [template, setTemplate] = useState<FollowUpTemplate>("general");
  // Bumped after a save so the form comes back empty.
  const [logged, setLogged] = useState(0);
  const [promise, setPromise] = useState<{ date: string; amount: number }>();
  const [busy, setBusy] = useState(false);
  const [billing, setBilling] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [fixKey, setFixKey] = useState<string | null>(null);
  const [fixPhone, setFixPhone] = useState("");

  const { leadId, billingEmails, contacts, invoices } = customer;
  const call = bestContact(contacts);

  const [issues, setIssues] = useState<IssueContext | null>(null);
  const [issuesError, setIssuesError] = useState(false);
  const statementQuery = invoices.slice(0, 50).map((i) => i.id).join(",");
  const loadIssues = useCallback(async () => {
    try {
      const res = await fetch(`/api/accounting/receivables/issues?statementIds=${statementQuery}`);
      if (!res.ok) throw new Error();
      const json: IssueContext = await res.json();
      setIssues(json.available ? json : null);
      setIssuesError(false);
    } catch {
      setIssuesError(true);
    }
  }, [statementQuery]);
  useEffect(() => {
    if (canLogCalls) void loadIssues();
  }, [canLogCalls, loadIssues]);
  const openIssues = issues?.issues.filter((i) => i.open).length ?? 0;
  const showIssues = !!issues || issuesError;
  const total = invoices.reduce((s, i) => s + i.balance, 0);

  const formValid =
    !!form.name.trim() &&
    (!!form.phone.trim() || !!form.email.trim()) &&
    (!form.email.trim() || EMAIL_RE.test(form.email.trim()));

  async function save(work: () => Promise<void>, done: string) {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      await onChanged();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const saveBilling = (emails: string[], done: string) =>
    save(() => send(`/api/leads/${leadId}`, "PATCH", { billing_emails: emails }), done);

  async function addBilling() {
    const email = billing.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return toast.error("That does not look like an email address");
    if (email === customer.primaryEmail.toLowerCase() || billingEmails.some((e) => e.toLowerCase() === email)) {
      return toast.error("That address is already on the list");
    }
    if (await saveBilling([...billingEmails, email], "Billing email added")) setBilling("");
  }

  async function addContact() {
    const email = form.email.trim().toLowerCase();
    const addToBilling =
      form.bill && !!email && email !== customer.primaryEmail.toLowerCase() && !billingEmails.includes(email);
    const ok = await save(async () => {
      await send(`/api/leads/${leadId}/contacts`, "POST", {
        full_name: form.name.trim(),
        mobile: form.phone.trim(),
        email,
        contact_role: form.role,
      });
      if (addToBilling) await send(`/api/leads/${leadId}`, "PATCH", { billing_emails: [...billingEmails, email] });
    }, "Contact saved");
    if (ok) setForm(emptyForm);
  }

  async function savePhone(c: PartyContact) {
    const record = c.record;
    if (!record) return;
    if (fixPhone.replace(/\D/g, "").length < 8) return toast.error("Enter the full number");
    const ok = await save(() => {
      if (record.type === "lead") return send(`/api/leads/${record.leadId}`, "PATCH", { mobile: fixPhone });
      const base = record.type === "lead_contact" ? `leads/${record.leadId}` : `contracts/${record.contractId}`;
      return send(`/api/${base}/contacts`, "PATCH", { contact_id: record.contactId, mobile: fixPhone });
    }, "Number saved");
    if (ok) setFixKey(null);
  }

  async function onCallSaved(outcome: CallOutcome, draftEmail: boolean, promised?: { date: string; amount: number }) {
    setPromise(promised);
    await Promise.all([onChanged(), loadIssues()]);
    setLogged((n) => n + 1);
    if (draftEmail) {
      setTemplate(TEMPLATE_FOR[outcome] ?? "general");
      setComposing(true);
    } else {
      setTab("history");
    }
  }

  if (composing) {
    return (
      <FollowUpComposer
        customer={customer}
        contactName={(call ?? contacts[0])?.name ?? ""}
        initialTemplate={template}
        promise={promise}
        onBack={() => setComposing(false)}
        onSent={onChanged}
      />
    );
  }

  const emailButton = canEmail && invoices.some((i) => i.chaseable) && (
    <Button variant="outline" className="flex-1 min-w-0 min-h-10 px-2" onClick={() => { setTemplate("general"); setPromise(undefined); setComposing(true); }}>
      <Mail className="h-4 w-4 mr-1" /> Email
    </Button>
  );

  return (
    <>
      <div className="border-b px-4 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <SheetTitle className="text-base font-semibold break-words">{customer.name}</SheetTitle>
            <Link href={customer.href} className="text-xs text-teal-700 hover:underline">Open customer page</Link>
            <div className="text-lg font-bold text-teal-700">{formatCurrency(total)} <span className="text-xs font-normal text-muted-foreground">outstanding</span></div>
          </div>
          <Button variant="outline" size="sm" onClick={onClose} className="shrink-0 min-h-10">
            <X className="h-4 w-4 mr-1" /> Close
          </Button>
        </div>

        <div className="mt-2 rounded-lg border border-teal-100 bg-teal-50/60 p-3">
          {call ? (
            <>
              <div className="text-sm">
                <span className="font-semibold">{call.name}</span>{" "}
                <span className="text-xs text-muted-foreground">{roleLabel(call.role)}</span>
                <div className="font-semibold">{call.phone}</div>
              </div>
              <div className="mt-2 flex gap-2">
                <Button asChild className="flex-1 min-w-0 min-h-10 px-2 bg-teal-700 hover:bg-teal-800">
                  <a href={`tel:${call.phone}`}><Phone className="h-4 w-4 mr-1" /> Call</a>
                </Button>
                <Button asChild variant="outline" className="flex-1 min-w-0 min-h-10 px-2">
                  <a href={whatsappUrl(call.phone)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4 mr-1" /> WhatsApp</a>
                </Button>
                {emailButton}
              </div>
            </>
          ) : (
            <>
              <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700">No phone number on file</Badge>
              {emailButton && <div className="mt-2 flex">{emailButton}</div>}
            </>
          )}
          {leadId && (
            <div className="mt-2 border-t border-dashed border-teal-200 pt-2 text-xs break-words">
              <span className="font-semibold">Billing emails:</span>{" "}
              {billingEmails.length > 0 ? billingEmails.join(", ") : <span className="text-muted-foreground">none added</span>}{" "}
              <button type="button" onClick={() => setTab("contacts")} className="font-semibold text-teal-700 px-1">
                {billingEmails.length > 0 ? "Edit" : "Add"}
              </button>
            </div>
          )}
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList className={`mx-4 mt-3 grid ${!canLogCalls ? "grid-cols-2" : showIssues ? "grid-cols-5" : "grid-cols-4"}`}>
          {canLogCalls && <TabsTrigger value="log" className="px-1 text-xs sm:text-sm">Log call</TabsTrigger>}
          {showIssues && <TabsTrigger value="issues" className="px-1 text-xs sm:text-sm">Issues{openIssues > 0 ? ` (${openIssues})` : ""}</TabsTrigger>}
          {/* Five tabs leave no room for these counts on a phone. */}
          <TabsTrigger value="contacts" className="px-1 text-xs sm:text-sm">Contacts<span className={showIssues ? "hidden sm:inline" : ""}>&nbsp;({contacts.length})</span></TabsTrigger>
          <TabsTrigger value="invoices" className="px-1 text-xs sm:text-sm">Invoices<span className={showIssues ? "hidden sm:inline" : ""}>&nbsp;({invoices.length})</span></TabsTrigger>
          {canLogCalls && <TabsTrigger value="history" className="px-1 text-xs sm:text-sm">History</TabsTrigger>}
        </TabsList>

        {canLogCalls && (
          <>
            {/* Kept mounted so a half-typed note survives a look at another tab. */}
            <TabsContent value="log" forceMount className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 data-[state=inactive]:hidden">
              <CallLogForm key={logged} customer={customer} defaultKey={(call ?? contacts[0])?.key} canEmail={canEmail} issues={issues} onViewIssues={() => setTab("issues")} onSaved={onCallSaved} />
            </TabsContent>
            <TabsContent value="history" className="min-h-0 flex-1 overflow-y-auto px-4 pb-10">
              <CallHistory statementIds={invoices.map((i) => i.id)} issues={issues?.issues ?? []} />
            </TabsContent>
          </>
        )}

        {showIssues && (
          <TabsContent value="issues" className="min-h-0 flex-1 overflow-y-auto px-4 pb-10">
            {issuesError && (
              <p className="mb-2 text-sm text-red-600">
                Could not load the issues. <button type="button" onClick={() => void loadIssues()} className="font-semibold underline">Try again</button>
              </p>
            )}
            {issues && <CustomerIssues issues={issues.issues} />}
          </TabsContent>
        )}

        <TabsContent value="contacts" className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 space-y-5">
          {leadId && (
            <section>
              <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">Billing emails</h3>
              <p className="mb-2 text-xs text-muted-foreground">
                Added to invoice emails{customer.primaryEmail ? ` along with ${customer.primaryEmail}` : ""}. Automatic payment reminders do not go to these yet.
              </p>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {billingEmails.map((e) => (
                  <span key={e} className="inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 py-1 pl-3 pr-1 text-xs break-all">
                    {e}
                    {removing === e ? (
                      <button type="button" disabled={busy} onClick={async () => { if (await saveBilling(billingEmails.filter((x) => x !== e), "Billing email removed")) setRemoving(null); }} className="rounded-full bg-red-600 px-2 py-0.5 font-semibold text-white">
                        Remove?
                      </button>
                    ) : (
                      <button type="button" aria-label={`Remove ${e}`} onClick={() => setRemoving(e)} className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-emerald-100">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); addBilling(); }}>
                <Input type="email" inputMode="email" autoCapitalize="off" aria-label="Add a billing email" placeholder="name@company.com" value={billing} onChange={(e) => setBilling(e.target.value)} />
                <Button type="submit" disabled={busy || !billing.trim()} className="bg-teal-700 hover:bg-teal-800">Add</Button>
              </form>
            </section>
          )}

          <section>
            <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">People</h3>
            {contacts.length === 0 && <p className="text-sm text-muted-foreground">Nobody on file.</p>}
            <div className="space-y-2">
              {contacts.map((c) => (
                <div key={c.key} className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm">
                    <span className="font-semibold">{c.name}</span>
                    <Badge variant="outline" className="text-[10px]">{roleLabel(c.role)}</Badge>
                  </div>
                  <div className="text-sm">{c.phone || <span className="text-muted-foreground">No phone on file</span>}</div>
                  <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{c.email}{c.email ? " · " : ""}{c.source}</div>
                  {fixKey === c.key ? (
                    <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); savePhone(c); }}>
                      <Input type="tel" inputMode="tel" autoFocus aria-label={`Phone number for ${c.name}`} placeholder="Phone number" value={fixPhone} onChange={(e) => setFixPhone(e.target.value)} />
                      <Button type="submit" disabled={busy} className="bg-teal-700 hover:bg-teal-800">Save</Button>
                      <Button type="button" variant="outline" onClick={() => setFixKey(null)}>Cancel</Button>
                    </form>
                  ) : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {c.phone && (
                        <>
                          <Button asChild size="sm" className="bg-teal-700 hover:bg-teal-800"><a href={`tel:${c.phone}`}>Call</a></Button>
                          <Button asChild size="sm" variant="outline"><a href={whatsappUrl(c.phone)} target="_blank" rel="noreferrer">WhatsApp</a></Button>
                          <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(c.phone).then(() => toast.success("Number copied"), () => toast.error("Could not copy"))}>Copy</Button>
                        </>
                      )}
                      {c.record && (
                        <Button size="sm" variant="ghost" onClick={() => { setFixKey(c.key); setFixPhone(c.phone); }}>
                          {c.phone ? "Correct number" : "Add number"}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {leadId && (
            <section>
              <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">Add a contact</h3>
              <form className="space-y-2 rounded-lg border p-3" onSubmit={(e) => { e.preventDefault(); if (formValid) addContact(); }}>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input aria-label="Name" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  <Input type="tel" inputMode="tel" aria-label="Phone" placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                  <Input type="email" inputMode="email" autoCapitalize="off" aria-label="Email" placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                  <select aria-label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className="h-10 rounded-md border border-input bg-background px-3 text-base sm:text-sm">
                    {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={form.bill} onChange={(e) => setForm({ ...form, bill: e.target.checked })} />
                    Add this email to billing emails
                  </label>
                  <Button type="submit" disabled={busy || !formValid} className="bg-teal-700 hover:bg-teal-800">
                    {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save contact
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">A name and either a phone or an email.</p>
              </form>
            </section>
          )}
        </TabsContent>

        <TabsContent value="invoices" className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 space-y-2">
          {invoices.map((i) => (
            <div key={i.id} className="rounded-lg border p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold break-all">{i.number}</div>
                  <Link href={i.href} className="text-xs text-teal-700 hover:underline">{i.reference}</Link>
                  <div className="text-xs text-muted-foreground">
                    due {i.dueDate ? formatDate(i.dueDate) : "—"}
                    {i.daysOverdue !== null && i.daysOverdue > 0 && <span className="text-red-600"> · {i.daysOverdue}d overdue</span>}
                  </div>
                </div>
                <div className="text-sm font-bold whitespace-nowrap">{formatCurrency(i.balance)}</div>
              </div>
              {i.pdfHref ? (
                <Button asChild size="sm" variant="outline" className="mt-2">
                  <a href={i.pdfHref} target="_blank" rel="noreferrer"><FileDown className="h-3.5 w-3.5 mr-1" /> View PDF</a>
                </Button>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">GST invoice pending</p>
              )}
            </div>
          ))}
          {customer.statementEndpoint && (
            <div className="pt-2"><StatementOfAccountButton endpoint={customer.statementEndpoint} /></div>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

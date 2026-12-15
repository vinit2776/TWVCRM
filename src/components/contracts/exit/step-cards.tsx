"use client";

/** The exit's sign-off cards: sales clearance (2), manager verifies claims (4), accounts (5). */

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  buildDamageInvoice, EXIT_ACCOUNTS_ROLES, EXIT_CHARGE_TYPE_LABELS, EXIT_CLAIMS_APPROVE_ROLES, EXIT_SALES_CLEAR_ROLES,
  istDateOf, mayApproveClaims, type ExitChargeType,
} from "@/lib/contract-exit";
import { EXIT_DAMAGE_GST_PERCENT } from "@/lib/exit-guide";
import type { ExitView } from "@/lib/contract-exit-server";
import { EXITS_CHANGED_EVENT } from "@/hooks/use-sidebar-badges";
import { formatCurrency, formatDate } from "@/lib/utils";

interface CardProps {
  contractId: string;
  view: ExitView;
  role: string;
  userId: string | null;
  /** Locked once the refund has been sent for approval. */
  locked: boolean;
  onChanged: () => void;
}

const DONE = "bg-green-100 text-green-800";
const WAITING = "bg-amber-100 text-amber-800";
const LATER = "bg-gray-100 text-gray-700";

function useStep(contractId: string, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const run = async (body: Record<string, unknown>, okMsg: string, url = `/api/contracts/${contractId}/exit/steps`) => {
    setBusy(true);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (res.ok) { toast.success(okMsg); onChanged(); window.dispatchEvent(new Event(EXITS_CHANGED_EVENT)); return true; }
    const err = await res.json().catch(() => null);
    toast.error(err?.error || "That didn't work");
    return false;
  };
  return { busy, run };
}

/** Step 2: sales confirms the customer side. */
export function SalesClearanceCard({ contractId, view, role, locked, onChanged }: CardProps) {
  const { busy, run } = useStep(contractId, onChanged);
  const [checks, setChecks] = useState([false, false]);
  const [note, setNote] = useState("");
  const { exit, process: p } = view;
  const mine = (EXIT_SALES_CLEAR_ROLES as readonly string[]).includes(role);

  return (
    <Card id="exit-sales">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          2 · Sales clearance
          <Badge variant="secondary" className={p.salesCleared ? DONE : WAITING}>{p.salesCleared ? "Cleared" : "Waiting on sales"}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {p.salesCleared ? (
          <>
            <p>Cleared by {p.names.sales ?? "sales"}, {formatDate(exit.sales_cleared_at as string)}.</p>
            {exit.sales_clearance_note && <p className="text-muted-foreground">Note: {exit.sales_clearance_note}</p>}
          </>
        ) : mine && !locked ? (
          <>
            {[
              `The customer has been told the last day (${formatDate(exit.last_day)}) and how the exit and refund work.`,
              "There's no renewal, move or downsizing on the table.",
            ].map((text, i) => (
              <label key={i} className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={checks[i]} onChange={(e) => setChecks((c) => c.map((v, j) => (j === i ? e.target.checked : v)))} />
                <span>{text}</span>
              </label>
            ))}
            <div className="space-y-1"><Label htmlFor="sales-note" className="text-xs">Note (internal, optional)</Label><Textarea id="sales-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></div>
            <Button size="sm" disabled={busy || !checks.every(Boolean)} onClick={() => run({ action: "sales_clear", note: note.trim() || undefined }, "Sales clearance given")}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Give sales clearance
            </Button>
            <p className="text-xs text-muted-foreground">Runs alongside the floor inspection. The refund bank details are asked for at step 6.</p>
          </>
        ) : (
          <p className="text-muted-foreground">Waiting on the salesperson. They confirm the customer knows the last day and the refund process, and that nothing else is planned.</p>
        )}
      </CardContent>
    </Card>
  );
}

/** Step 4: a manager who didn't list the claims checks and approves the amounts. */
export function ClaimsVerifyCard({ contractId, view, role, userId, locked, onChanged }: CardProps) {
  const { busy, run } = useStep(contractId, onChanged);
  const { exit, charges, process: p } = view;
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  const isManager = (EXIT_CLAIMS_APPROVE_ROLES as readonly string[]).includes(role);
  const allowed = isManager && !!userId && mayApproveClaims(userId, exit, charges as Array<{ added_by: string | null; updated_by?: string | null }>);

  const status = p.claimsApproved ? "Approved" : p.claimsSubmitted ? "Waiting on a manager" : "After the floor inspection";
  const amountOf = (id: string, asked: number) => (amounts[id] === undefined ? asked : Number(amounts[id]));
  const total = charges.reduce((n, c) => n + (p.claimsApproved ? Number(c.approved_amount ?? c.amount) : amountOf(c.id, c.amount)), 0);

  const approve = () => {
    const changed = charges.filter((c) => amountOf(c.id, c.amount) !== c.amount);
    if (changed.some((c) => !notes[c.id]?.trim())) { toast.error("Give a reason for every amount you change."); return; }
    run({
      action: "approve_claims",
      amounts: charges.map((c) => ({ id: c.id, approved_amount: amountOf(c.id, c.amount), note: notes[c.id]?.trim() || undefined })),
    }, "Claims approved. Accounts has been told.");
  };

  return (
    <Card id="exit-verify">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          4 · Manager verifies claims
          <Badge variant="secondary" className={p.claimsApproved ? DONE : p.claimsSubmitted ? WAITING : LATER}>{status}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {!p.claimsSubmitted && !p.claimsApproved ? (
          <p className="text-muted-foreground">Opens when the Floor Incharge submits the inspection.</p>
        ) : p.claimsApproved && charges.length === 0 ? (
          <p>No claims. Nothing to verify.</p>
        ) : (
          <>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead><tr className="border-b bg-muted/50 text-left">
                  <th className="px-3 py-2 font-medium">Claim</th>
                  <th className="px-3 py-2 text-right font-medium">Asked</th>
                  <th className="px-3 py-2 text-right font-medium">Approved</th>
                  <th className="px-3 py-2 font-medium">Reason for a change</th>
                </tr></thead>
                <tbody>
                  {charges.map((c) => {
                    const editing = !p.claimsApproved && allowed && !locked;
                    const v = amountOf(c.id, c.amount);
                    return (
                      <tr key={c.id} className="border-b last:border-0 align-top">
                        <td className="px-3 py-2">{EXIT_CHARGE_TYPE_LABELS[c.charge_type as ExitChargeType] ?? c.charge_type}: {c.description}<div className="text-xs text-muted-foreground">by {c.added_by_name ?? "—"}</div></td>
                        <td className="px-3 py-2 text-right">{formatCurrency(c.amount)}</td>
                        <td className="px-3 py-2 text-right">
                          {editing ? (
                            <Input className="ml-auto h-8 w-28 text-right" inputMode="decimal" value={amounts[c.id] ?? String(c.amount)}
                              onChange={(e) => setAmounts((a) => ({ ...a, [c.id]: e.target.value.replace(/[^\d.]/g, "") }))} />
                          ) : formatCurrency(p.claimsApproved ? Number(c.approved_amount ?? c.amount) : c.amount)}
                        </td>
                        <td className="px-3 py-2">
                          {editing ? (
                            v !== c.amount ? <Input className="h-8" placeholder="Why it changed" value={notes[c.id] ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [c.id]: e.target.value }))} /> : <span className="text-xs text-muted-foreground">—</span>
                          ) : <span className="text-xs text-muted-foreground">{c.approval_note || "—"}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex justify-between font-medium"><span>{p.claimsApproved ? "Approved" : "To approve"}, before GST</span><span>{formatCurrency(total)}</span></div>
            {p.claimsApproved ? (
              <p className="text-xs text-muted-foreground">Approved by {p.names.approved ?? "a manager"}, {formatDate(exit.claims_approved_at as string)}.</p>
            ) : locked ? null : !isManager ? (
              <p className="text-xs text-muted-foreground">Waiting on a manager who didn&apos;t list these claims.</p>
            ) : !allowed ? (
              <p className="text-xs text-amber-700">You listed or changed these claims, so another manager has to approve them.</p>
            ) : returning ? (
              <div className="space-y-2">
                <Textarea rows={2} placeholder="What should the Floor Incharge change?" value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setReturning(false)}>Cancel</Button>
                  <Button size="sm" variant="destructive" disabled={busy || reason.trim().length < 3}
                    onClick={async () => { if (await run({ action: "return_claims", reason: reason.trim() }, "Sent back to the Floor Incharge")) { setReturning(false); setReason(""); } }}>
                    Send back
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setReturning(true)}>Send back to Floor Incharge</Button>
                <Button size="sm" disabled={busy} onClick={approve}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Approve {formatCurrency(total)} of claims
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Step 5: accounts records the customer was told, raises the GST invoice and clears dues. */
export function AccountsCard({ contractId, view, role, locked, onChanged }: CardProps) {
  const { busy, run } = useStep(contractId, onChanged);
  const { exit, charges, process: p, settlement } = view;
  const mine = (EXIT_ACCOUNTS_ROLES as readonly string[]).includes(role);
  const [on, setOn] = useState(istDateOf(new Date()));
  const [how, setHow] = useState("");
  const [response, setResponse] = useState("");
  const invoice = buildDamageInvoice(charges, EXIT_DAMAGE_GST_PERCENT);
  const claims = p.approvedClaimsTotal > 0;
  const duesClear = settlement.unpaidInvoices <= 0 && settlement.unbilledUsage <= 0;
  const done = p.claimsApproved && (!claims || (p.customerInformed && p.damageInvoiceRaised)) && duesClear;

  return (
    <Card id="exit-accounts">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          5 · Accounts: invoice &amp; adjust
          <Badge variant="secondary" className={done ? DONE : p.claimsApproved ? WAITING : LATER}>
            {done ? "Qualifies for refund" : p.claimsApproved ? "Waiting on accounts" : "After the manager approves"}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!p.claimsApproved ? (
          <p className="text-muted-foreground">Opens when a manager approves the claims.</p>
        ) : (
          <>
            {claims && (
              <div className="space-y-2 rounded-md border p-3">
                <p className="font-medium">a · Tell the customer the charges</p>
                {p.customerInformed ? (
                  <p>Told on {formatDate(exit.customer_informed_on as string)} by {exit.customer_informed_how}{exit.customer_response ? `. Reply: ${exit.customer_response}` : ""}. Recorded by {p.names.informed ?? "accounts"}.</p>
                ) : mine && !locked ? (
                  <>
                    <p className="text-xs text-muted-foreground">The CRM doesn&apos;t contact the customer. Tell them the {formatCurrency(p.approvedClaimsTotal)} of claims plus GST yourself, then record it here. If they dispute it, ask the manager to look again.</p>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <div className="space-y-1"><Label htmlFor="inf-on" className="text-xs">Told on</Label><Input id="inf-on" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></div>
                      <div className="space-y-1"><Label htmlFor="inf-how" className="text-xs">How</Label><Input id="inf-how" placeholder="Email with photos" value={how} onChange={(e) => setHow(e.target.value)} /></div>
                      <div className="space-y-1"><Label htmlFor="inf-resp" className="text-xs">Their reply (optional)</Label><Input id="inf-resp" placeholder="Agreed" value={response} onChange={(e) => setResponse(e.target.value)} /></div>
                    </div>
                    <Button size="sm" disabled={busy || how.trim().length < 2} onClick={() => run({ action: "customer_informed", informed_on: on, how: how.trim(), response: response.trim() || undefined }, "Recorded")}>Record</Button>
                  </>
                ) : <p className="text-muted-foreground">Waiting on accounts.</p>}
              </div>
            )}

            {claims && (
              <div className="space-y-2 rounded-md border p-3">
                <p className="font-medium">b · GST invoice for the claims</p>
                {p.damageInvoiceRaised ? (
                  <p>Raised: <Link href="/invoices" className="underline">{p.damageInvoiceNumber ?? "invoice"}</Link>. It shows below as unpaid until the deposit is used against it.</p>
                ) : (
                  <>
                    <div className="space-y-0.5 text-xs">
                      {invoice.items.map((i) => <div key={i.description} className="flex justify-between"><span>{i.description}</span><span>{formatCurrency(i.total)}</span></div>)}
                      <div className="flex justify-between"><span>GST {EXIT_DAMAGE_GST_PERCENT}%</span><span>{formatCurrency(invoice.taxAmount)}</span></div>
                      <div className="flex justify-between border-t pt-1 font-medium"><span>Total</span><span>{formatCurrency(invoice.total)}</span></div>
                    </div>
                    {mine && !locked && (
                      <Button size="sm" disabled={busy || !p.customerInformed} title={p.customerInformed ? undefined : "Record that the customer was told first"}
                        onClick={() => run({}, "GST invoice raised", `/api/contracts/${contractId}/exit/damage-invoice`)}>
                        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Raise GST invoice for {formatCurrency(invoice.total)}
                      </Button>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="space-y-1 rounded-md border p-3">
              <p className="font-medium">{claims ? "c · " : ""}Clear what&apos;s owed</p>
              {duesClear ? (
                <p className="text-green-700">Nothing unpaid. {done ? `Qualifies for a refund of ${formatCurrency(settlement.refund)}.` : ""}</p>
              ) : (
                <p className="text-muted-foreground">
                  {formatCurrency(settlement.unpaidInvoices)} unpaid{settlement.unbilledUsage > 0 ? `, ${formatCurrency(settlement.unbilledUsage)} usage not invoiced` : ""}.
                  Record a payment, or press Use deposit in the Refund card below. Using the deposit needs approval from a second person.
                </p>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

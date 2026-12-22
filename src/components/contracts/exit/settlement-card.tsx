"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { computeClearance, splitRelease, SETTLEMENT_CLEAR_ROLES, SETTLEMENT_STATUS_LABELS } from "@/lib/exit-settlement";
import { EXIT_DAMAGE_GST_PERCENT, refundBlockers } from "@/lib/exit-guide";
import { formatCurrency, formatDate } from "@/lib/utils";
import { EMPTY_RELEASE, ReleaseSplitFields, type ReleaseChoice } from "@/components/contracts/exit/release-split";
import type { ExitView } from "@/lib/contract-exit-server";
import type { SettlementRow } from "@/lib/exit-settlement-server";

type View = ExitView & { settlementRecord?: SettlementRow | null };

const STATUS_STYLE: Record<string, string> = {
  pending_approval: "bg-amber-100 text-amber-800",
  returned: "bg-red-100 text-red-700",
  approved: "bg-blue-100 text-blue-800",
  paid: "bg-green-100 text-green-800",
  closed: "bg-gray-100 text-gray-700",
};

export function SettlementCard({ contractId, view, role, onChanged }: { contractId: string; view: View; role: string; onChanged: () => void }) {
  const [name, setName] = useState("");
  const [account, setAccount] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [sending, setSending] = useState(false);
  const [release, setRelease] = useState<ReleaseChoice>(EMPTY_RELEASE);
  const [applyingId, setApplyingId] = useState<string | null>(null);

  const rec = view.settlementRecord ?? null;
  const live = !!rec && rec.status !== "returned";
  const { settlement } = view;
  const clr = computeClearance(view.depositAvailable, settlement.charges);
  const blockers = refundBlockers({
    ...view.process,
    exitStatus: view.exit.status,
    unpaidInvoices: settlement.unpaidInvoices,
    unbilledUsage: settlement.unbilledUsage,
    hasLiveSettlement: live,
  });
  const canSend = (SETTLEMENT_CLEAR_ROLES as readonly string[]).includes(role);
  const canUseDeposit = ["accounts", "admin"].includes(role);

  const split = splitRelease(view.depositAvailable, settlement.charges, Number(release.refund) || 0, Number(release.transfer) || 0);
  const refunding = Number(release.refund) > 0;
  const moving = Number(release.transfer) > 0;
  const choiceProblem = "error" in split
    ? split.error
    : moving && !release.to ? "Choose the customer receiving the deposit."
    : moving && release.reason.trim().length < 3 ? "Give a reason for moving the deposit."
    : null;

  const applyDeposit = async (invoice: View["unpaidInvoices"][number]) => {
    const amount = Math.min(invoice.balance_due - invoice.deposit_pending, view.depositPool);
    if (!window.confirm(`Use ${formatCurrency(amount)} of the deposit against invoice ${invoice.reference ?? ""}? It then needs approval.`)) return;
    setApplyingId(invoice.id);
    const res = await fetch(`/api/billing-statements/${invoice.id}/deposit-adjustment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: Math.round(amount * 100) / 100 }),
    });
    setApplyingId(null);
    if (res.ok) { toast.success("Sent for approval"); onChanged(); }
    else { const err = await res.json().catch(() => null); toast.error(err?.error || "Couldn't use the deposit"); }
  };

  const send = async () => {
    setSending(true);
    const form = new FormData();
    form.set("refund_amount", release.refund || "0");
    form.set("transfer_amount", release.transfer || "0");
    if (refunding) {
      form.set("bank_account_name", name);
      form.set("bank_account_number", account);
      form.set("bank_ifsc", ifsc);
    }
    if (moving && release.to) {
      form.set("transfer_lead_id", release.to.id);
      form.set("transfer_reason", release.reason.trim());
      if (release.proof) form.set("proof", release.proof);
    }
    const res = await fetch(`/api/contracts/${contractId}/exit/settlement`, { method: "POST", body: form });
    setSending(false);
    if (res.ok) { toast.success("Sent for admin approval"); onChanged(); }
    else { const err = await res.json().catch(() => null); toast.error(err?.error || "Couldn't send for approval"); }
  };

  return (
    <Card id="exit-settlement">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          6 · Refund
          {rec ? (
            <Badge variant="secondary" className={STATUS_STYLE[rec.status]}>{SETTLEMENT_STATUS_LABELS[rec.status]}</Badge>
          ) : (
            <Badge variant="secondary" className="bg-gray-100 text-gray-700">Not sent yet</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-1.5 text-sm">
        <div className="flex justify-between"><span className="text-muted-foreground">Releasable deposit</span><span>{formatCurrency(live && rec ? rec.deposit_amount : settlement.depositAvailable)}</span></div>
        {view.reservedForOthers > 0 && !live && (
          <p className="text-xs text-amber-700">
            The customer&apos;s pooled deposit is {formatCurrency(view.depositPool)}. {formatCurrency(view.reservedForOthers)} is held back for {view.reservedContracts.join(", ")}.
          </p>
        )}
        {live && rec ? (
          rec.charges_total > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Inspection charges</span><span>− {formatCurrency(rec.charges_total)}</span></div>
        ) : view.process.damageInvoiceRaised ? (
          <div className="flex justify-between"><span className="text-muted-foreground">Claims</span><span>on invoice {view.process.damageInvoiceNumber ?? ""}, settled below</span></div>
        ) : settlement.charges > 0 && (
          <div className="flex justify-between"><span className="text-muted-foreground">Claims with {EXIT_DAMAGE_GST_PERCENT}% GST, once invoiced</span><span>− {formatCurrency(settlement.charges)}</span></div>
        )}
        <div className="mt-2 flex justify-between border-t pt-2 font-medium">
          {(live && rec ? rec.outcome : clr.outcome) === "owed" ? (
            <><span>Customer owes after the deposit</span><span>{formatCurrency(live && rec ? rec.owed_amount : clr.owed)}</span></>
          ) : (
            <><span>Left after charges</span><span>{formatCurrency(live && rec ? rec.refund_amount + rec.transfer_amount + rec.kept_amount : clr.refund)}</span></>
          )}
        </div>
        {live && rec && (
          <div className="space-y-0.5 text-xs">
            {rec.refund_amount > 0 && <div className="flex justify-between"><span>Refund</span><span>{formatCurrency(rec.refund_amount)}</span></div>}
            {rec.transfer_amount > 0 && <div className="flex justify-between"><span>Move to another customer</span><span>{formatCurrency(rec.transfer_amount)}</span></div>}
            {rec.kept_amount > 0 && <div className="flex justify-between"><span>Kept for this customer</span><span>{formatCurrency(rec.kept_amount)}</span></div>}
          </div>
        )}

        {!live && (settlement.unpaidInvoices > 0 || settlement.unbilledUsage > 0) && (
          <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <p className="font-medium">Clear these first.</p>
            {view.unpaidInvoices.map((i) => (
              <div key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                <span>Unpaid {i.adhoc ? "ad-hoc " : ""}invoice {i.reference ?? ""} · {formatCurrency(i.balance_due)}</span>
                <span className="flex items-center gap-2">
                  <Link href={i.adhoc ? `/billing?statement=${i.id}` : `/billing?contract_id=${i.contract_id}`} className="underline">Record payment</Link>
                  {i.deposit_pending > 0 ? (
                    <Link href={`/contracts/${i.contract_id}`} className="underline">{formatCurrency(i.deposit_pending)} of deposit awaiting approval</Link>
                  ) : canUseDeposit && view.depositPool > 0 && (
                    <Button size="sm" variant="outline" className="h-6 text-[11px]" disabled={applyingId === i.id} onClick={() => applyDeposit(i)}>Use deposit</Button>
                  )}
                </span>
              </div>
            ))}
            {settlement.unbilledUsage > 0 && (
              <div className="flex justify-between"><span>Unbilled usage (before GST), invoice it in Billing</span><span>{formatCurrency(settlement.unbilledUsage)}</span></div>
            )}
          </div>
        )}

        {rec?.status === "returned" && (
          <div className="mt-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            Returned by the admin on {formatDate(rec.returned_at as string)}: {rec.return_reason}. The charges are unlocked; make the changes and send it again.
          </div>
        )}

        {live && rec && (
          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
            <div>Sent for approval {formatDate(rec.cleared_at)}</div>
            {rec.approved_at && <div>Approved {formatDate(rec.approved_at)}</div>}
            {rec.paid_at && <div>Paid {rec.payment_date ? formatDate(rec.payment_date) : formatDate(rec.paid_at)} · UTR {rec.payment_reference}</div>}
            <Button asChild size="sm" variant="outline" className="mt-1">
              <Link href={`/accounting/exit-settlements/${rec.id}`}>Open approval and payment</Link>
            </Button>
          </div>
        )}

        {!live && canSend && (
          <div className="mt-3 space-y-3 border-t pt-3">
            {clr.refund > 0 && blockers.length === 0 && (
              <ReleaseSplitFields free={clr.refund} kept={"error" in split ? 0 : split.kept} value={release} onChange={setRelease} />
            )}
            {refunding && blockers.length === 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium">Refund bank details</p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <div className="space-y-1"><Label htmlFor="bk-name" className="text-xs">Account name</Label><Input id="bk-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
                  <div className="space-y-1"><Label htmlFor="bk-acc" className="text-xs">Account number</Label><Input id="bk-acc" inputMode="numeric" value={account} onChange={(e) => setAccount(e.target.value)} /></div>
                  <div className="space-y-1"><Label htmlFor="bk-ifsc" className="text-xs">IFSC</Label><Input id="bk-ifsc" value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase())} /></div>
                </div>
              </div>
            )}
            {blockers.length === 0 && choiceProblem && <p className="text-xs text-amber-700">{choiceProblem}</p>}
            {blockers.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                {blockers.map((b) => <li key={b}>{b}</li>)}
              </ul>
            )}
            <Button size="sm" onClick={send} disabled={sending || blockers.length > 0 || !!choiceProblem}>
              {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Send for approval
            </Button>
            <p className="text-xs text-muted-foreground">An admin other than you approves it, then accounts pays to these bank details. Every step locks once it is sent. The customer is not contacted.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

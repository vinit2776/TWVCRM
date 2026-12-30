"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Link2, Loader2, MessageCircle, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ClaimForm } from "@/components/facility/task-spend-claim";
import { PettyForm } from "@/components/facility/task-spend-petty";
import { UseCashForm, type OpenSlip } from "@/components/facility/task-spend-cash";
import { PaidDetails, RecordPaidForm, type PaidOptions, type PaidRecord } from "@/components/facility/task-spend-paid";
import { PROCUREMENT_DEPARTMENT_LABELS } from "@/lib/constants";
import { SPEND_DEPARTMENTS, spendShareMessage, whatsappLink, type SpendBill, type SpendPettyEntry, type SpendState } from "@/lib/task-spend";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

export const SPEND_TONE_CLASSES: Record<SpendState["tone"], string> = {
  amber: "bg-amber-100 text-amber-800",
  blue: "bg-blue-100 text-blue-800",
  green: "bg-green-100 text-green-800",
  red: "bg-red-100 text-red-800",
  grey: "bg-muted text-muted-foreground",
};

interface SpendRequestView extends PaidRecord {
  id: string;
  pr_number: string;
  status: string;
  total_estimated_amount: number;
  notes: string | null;
  rejection_reason: string | null;
  created_at: string;
  approved_at: string | null;
  requester_name: string | null;
  approver_name: string | null;
  spend_vendor_name: string | null;
  spend_po_suggested: boolean;
  spend_po_required: boolean | null;
  spend_after_work: boolean;
  po_numbers?: string[];
  bills?: SpendBill[];
  petty?: SpendPettyEntry[];
  can_pay_petty?: boolean;
  can_use_cash?: boolean;
  petty_remaining?: number;
  state: SpendState;
  decision_block: string | null;
  can_change: boolean;
}

interface SpendData {
  requests: SpendRequestView[];
  can_raise: boolean;
  open_slips?: OpenSlip[];
  can_decide_role: boolean;
  can_open_mr: boolean;
  can_add_bill: boolean;
  threshold: number;
  companies: { id: string; name: string; brand_name: string | null }[];
  default_company_id: string | null;
  vendors: { id: string; name: string }[];
  staff: PaidOptions["staff"];
  approvers: PaidOptions["approvers"];
  viewer_id: string;
}

const NO_VENDOR = "none";
const OTHER_VENDOR = "other";

export function TaskSpendCard({
  issueId,
  issueNumber,
  title,
  onChanged,
}: {
  issueId: string;
  issueNumber: string;
  title: string;
  onChanged?: () => void;
}) {
  const [data, setData] = useState<SpendData | null>(null);
  const [adding, setAdding] = useState<"request" | "paid" | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/facility/issues/${issueId}/spend`);
    if (!res.ok) return;
    const json = await res.json();
    setData(json.data ?? null);
  }, [issueId]);

  useEffect(() => { load(); }, [load]);

  // A shared link opens the ticket at this card.
  useEffect(() => {
    if (!data || scrolled.current) return;
    if (new URLSearchParams(window.location.search).get("focus") !== "spend") return;
    // Cards above this one load on their own and push it down, so scroll once they have.
    const timer = setTimeout(() => {
      scrolled.current = true;
      cardRef.current?.scrollIntoView({ block: "start" });
    }, 600);
    return () => clearTimeout(timer);
  }, [data]);

  const refresh = async () => {
    await load();
    onChanged?.();
  };

  // Nothing to show until it loads, or while the database change is not applied.
  if (!data) return null;

  const live = data.requests.filter((r) => r.status !== "cancelled");
  const withdrawn = data.requests.length - live.length;

  return (
    <div ref={cardRef} className="rounded-lg border bg-card p-4 space-y-3 scroll-mt-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">Spend</div>
        {live.length === 0 && <span className={cn("rounded-full px-2 py-0.5 text-xs", SPEND_TONE_CLASSES.grey)}>No spend</span>}
      </div>

      {live.map((r) => (
        <SpendItem
          key={r.id}
          request={r}
          data={data}
          issueId={issueId}
          issueNumber={issueNumber}
          title={title}
          onChanged={refresh}
        />
      ))}

      {adding === "paid" ? (
        <RecordPaidForm
          options={data}
          issueId={issueId}
          defaultPurpose={title}
          onClose={() => setAdding(null)}
          onSaved={async () => { setAdding(null); await refresh(); }}
        />
      ) : adding === "request" ? (
        <AddSpendForm
          data={data}
          issueId={issueId}
          defaultPurpose={title}
          onClose={() => setAdding(null)}
          onSaved={async () => { setAdding(null); await refresh(); }}
        />
      ) : data.can_raise ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setAdding("request")}>
            <Plus className="h-4 w-4 mr-1" /> {live.length ? "Add another spend" : "Add spend"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAdding("paid")}>
            Already paid? Record it
          </Button>
        </div>
      ) : live.length === 0 ? (
        <p className="text-sm text-muted-foreground">The person working on this ticket can add a spend.</p>
      ) : null}

      {withdrawn > 0 && <p className="text-xs text-muted-foreground">{withdrawn} withdrawn request{withdrawn > 1 ? "s" : ""} not shown.</p>}

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none">How does this work?</summary>
        <ol className="mt-1 list-decimal pl-4 space-y-0.5">
          <li>Add spend when the work needs money, before or after it is done.</li>
          <li>It becomes a material request. A manager approves up to {formatCurrency(data.threshold)}, an admin above that. Nobody approves their own.</li>
          <li>The approver decides whether a purchase order is needed.</li>
          <li>Closing the ticket does not wait for any of this. If a spend sits too long, message the person it is waiting on. Managers, accounts, office admins and admins see every stuck spend, and monthly totals by centre, under Facility → Task Spend.</li>
          <li>Money already paid and approved verbally goes under “Already paid”. The person named confirms it.</li>
          <li>Used company cash on an approved spend? Press “I used company cash” and attach the bill. Accounts checks it, and this task shows the step it is at.</li>
          <li>Paid an approved spend from your own pocket? Press “I paid this from my own pocket”, attach the bill, and claim up to the approved amount. It shows in Finance → Acc Payables → Staff claims, where accounts check the bill and repay you. They can send it back with a reason, and you can withdraw it until it is repaid.</li>
        </ol>
      </details>
    </div>
  );
}

function SpendItem({
  request: r,
  data,
  issueId,
  issueNumber,
  title,
  onChanged,
}: {
  request: SpendRequestView;
  data: SpendData;
  issueId: string;
  issueNumber: string;
  title: string;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [poRequired, setPoRequired] = useState(r.spend_po_suggested);
  const [rejectReason, setRejectReason] = useState("");
  const [amount, setAmount] = useState(String(r.total_estimated_amount));
  const [purpose, setPurpose] = useState(r.notes ?? "");

  const { state } = r;
  const paidEarlier = !!r.spend_paid_on;
  const isClaim = r.spend_claim_amount != null;
  // "Entered by / confirmed by" describes a past payment; a claim was approved the normal way first.
  const pastRecord = paidEarlier && !isClaim;
  const [claiming, setClaiming] = useState(false);
  const [payingPetty, setPayingPetty] = useState(false);
  // A past payment is dated to the day paid; "waiting since" means since it was entered.
  const since = paidEarlier ? r.spend_recorded_at : r.status === "submitted" ? r.created_at : r.approved_at;

  const shareText = () =>
    spendShareMessage({
      issueNumber,
      title,
      amount: Number(r.total_estimated_amount),
      prNumber: r.pr_number,
      nextStep: state.nextStep,
      url: `${window.location.origin}/facility/issues/${issueId}?focus=spend`,
    });

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareText());
      toast.success("Message and link copied. Paste it in WhatsApp");
    } catch {
      toast.error("Could not copy. Copy the address from the browser instead");
    }
  };

  const send = async (url: string, body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "That did not work");
        return;
      }
      toast.success(done);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const decide = (body: Record<string, unknown>, done: string) =>
    send(`/api/procurement/requests/${r.id}`, body, done);
  const change = (body: Record<string, unknown>, done: string) =>
    send(`/api/facility/issues/${issueId}/spend`, { pr_id: r.id, ...body }, done);

  return (
    <div className="rounded-md border p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <span className="font-semibold">{formatCurrency(r.total_estimated_amount)}</span>
          {r.spend_vendor_name ? ` · ${r.spend_vendor_name}` : ""}
        </div>
        <span className={cn("rounded-full px-2 py-0.5 text-xs", SPEND_TONE_CLASSES[state.tone])}>{state.label}</span>
      </div>
      <p className="text-sm">{r.notes}</p>
      <p className="text-xs text-muted-foreground">
        {data.can_open_mr ? (
          <Link href={`/procurement/requests/${r.id}`} className="font-mono underline">{r.pr_number}</Link>
        ) : (
          <span className="font-mono">{r.pr_number}</span>
        )}
        {pastRecord ? " · entered by " : " · raised by "}{r.requester_name ?? "—"}
        {pastRecord ? "" : ` on ${formatDate(r.created_at)}`}
        {pastRecord && r.approver_name ? ` · ${r.status === "rejected" ? "not approved, says" : "approval confirmed by"} ${r.approver_name}` : ""}
        {!pastRecord && r.approved_at && r.approver_name ? ` · ${r.status === "rejected" ? "rejected" : "approved"} by ${r.approver_name} on ${formatDate(r.approved_at)}` : ""}
        {r.po_numbers?.length ? ` · ${r.po_numbers.join(", ")}` : ""}
      </p>
      {isClaim && (
        <ol className="flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Where this claim is">
          {[
            { label: "Approved", done: true },
            { label: "Paid by staff and claimed", done: true },
            { label: "Accounts check the bill and repay", done: !!r.spend_repaid_on },
          ].map((step, i) => (
            <li key={step.label} className={cn("rounded-full px-2 py-0.5", step.done ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800")}>
              {step.done ? "✓" : `${i + 1}.`} {step.label}
            </li>
          ))}
        </ol>
      )}
      {paidEarlier && <PaidDetails record={r} issueId={issueId} onChanged={onChanged} />}
      {!paidEarlier && r.status === "approved" && (r.petty?.length ?? 0) > 0 && (
        <ul className="text-xs space-y-0.5">
          {r.petty!.map((e) => {
            if (e.slip) {
              return (
                <li key={e.id}>
                  Company cash <Link href="/petty-cash" className="font-mono underline">{e.entry_number}</Link> · {formatCurrency(e.amount)} ·{" "}
                  {e.slip === "accepted" ? "bill accepted by Accounts" : e.slip === "sent" ? "waiting for Accounts to check"
                    : e.slip === "sent_back" ? <span className="text-red-700">sent back — {e.rejection_note}. <Link href="/petty-cash?tab=my-cash" className="underline">Fix it on My spends</Link></span>
                    : <>not submitted yet. <Link href="/petty-cash?tab=my-cash" className="underline">Submit it on My spends</Link></>}
                </li>
              );
            }
            const closed = e.status === "rejected";
            return (
              <li key={e.id}>
                Petty cash <Link href="/petty-cash" className="font-mono underline">{e.entry_number}</Link> · {formatCurrency(e.amount)} ·{" "}
                {e.withdrawn_at ? "withdrawn" : e.status === "approved" ? "approved, paid from petty cash" : e.status === "pending_admin" ? "waiting for second approval" : e.status === "rejected" ? "rejected" : "waiting for your manager"}
                {closed && !e.withdrawn_at && e.rejection_note ? (
                  <span className="text-red-700"> — {e.rejection_note}. <Link href="/petty-cash" className="underline">Fix and resubmit in Petty Cash → My Expenses</Link></span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {r.can_withdraw_claim && !claiming && (
        <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => send(`/api/facility/issues/${issueId}/spend/paid`, { action: "withdraw_claim", pr_id: r.id }, "Claim withdrawn")}>
          Withdraw this claim (entered by mistake)
        </Button>
      )}
      {r.can_pay_petty && !claiming && (
        payingPetty ? (
          <PettyForm
            prId={r.id}
            prNumber={r.pr_number}
            remaining={Number(r.petty_remaining ?? r.total_estimated_amount)}
            defaultDescription={title}
            onClose={() => setPayingPetty(false)}
            onSaved={async () => { setPayingPetty(false); await onChanged(); }}
          />
        ) : (
          <div className="space-y-1">
            <Button size="sm" variant="outline" onClick={() => setPayingPetty(true)}>Pay from petty cash</Button>
            <p className="text-xs text-muted-foreground">Log it in your petty cash with the bill; your manager approves it there.</p>
          </div>
        )
      )}
      {r.can_use_cash && !claiming && (
        payingPetty ? (
          <UseCashForm
            prId={r.id}
            prNumber={r.pr_number}
            remaining={Number(r.petty_remaining ?? r.total_estimated_amount)}
            defaultDescription={title}
            slips={data.open_slips ?? []}
            onClose={() => setPayingPetty(false)}
            onSaved={async () => { setPayingPetty(false); await onChanged(); }}
          />
        ) : (
          <div className="space-y-1">
            <Button size="sm" variant="outline" onClick={() => setPayingPetty(true)}>I used company cash</Button>
            <p className="text-xs text-muted-foreground">For cash Accounts gave you. Accounts checks the bill.</p>
          </div>
        )
      )}
      {r.can_claim && !payingPetty && (
        claiming ? (
          <ClaimForm
            issueId={issueId}
            prId={r.id}
            approvedAmount={Number(r.total_estimated_amount)}
            hasBill={!!r.has_bill}
            onClose={() => setClaiming(false)}
            onSaved={async () => { setClaiming(false); await onChanged(); }}
          />
        ) : (
          <div className="space-y-1">
            <Button size="sm" variant="outline" onClick={() => setClaiming(true)}>I paid this from my own pocket</Button>
            <p className="text-xs text-muted-foreground">Claim it back: attach the bill and accounts will repay you.</p>
          </div>
        )
      )}
      {!paidEarlier && r.status === "approved" && (r.bills?.length ?? 0) > 0 && (
        <ul className="text-xs space-y-0.5">
          {r.bills!.map((b) => (
            <li key={b.id}>
              Vendor bill{" "}
              {data.can_open_mr ? <Link href={`/procurement/bills/${b.id}`} className="font-mono underline">{b.bill_number}</Link> : <span className="font-mono">{b.bill_number}</span>}
              {" · "}{formatCurrency(b.total_amount)}
              {" · "}{b.approval_status === "approved" ? (Number(b.amount_paid) + 0.005 >= Number(b.total_amount) ? "paid" : Number(b.amount_paid) > 0 ? `part paid (${formatCurrency(b.amount_paid)})` : "approved, not paid") : "awaiting approval"}
            </li>
          ))}
        </ul>
      )}
      {!paidEarlier && r.status === "approved" && r.spend_po_required === false && data.can_add_bill && state.bucket !== "paid" && !(r.petty ?? []).some((e) => e.status !== "rejected" && !e.withdrawn_at) && (
        <Button size="sm" asChild>
          <Link href={`/procurement/bills/new?spend=${r.id}`}>{(r.bills?.length ?? 0) > 0 ? "Add another vendor bill" : "Add vendor bill"}</Link>
        </Button>
      )}
      {r.spend_after_work && !paidEarlier && <span className="inline-block rounded-full px-2 py-0.5 text-xs bg-red-100 text-red-800">Raised after the work was done</span>}
      {r.status === "rejected" && r.rejection_reason && (
        <p className="text-sm text-red-700">Reason: {r.rejection_reason}</p>
      )}

      {state.waitingOn && (
        <div className="rounded-md border-l-4 border-teal-700 bg-teal-50 px-3 py-2 text-sm text-teal-950 space-y-1">
          <div><span className="font-semibold">Waiting on:</span> {state.waitingOnViewer ? "You" : state.waitingOn}</div>
          <div><span className="font-semibold">Next step:</span> {state.nextStep}</div>
          {since && <div className="text-xs opacity-70">Since {formatDate(since)}</div>}
          <div className="flex flex-wrap gap-2 pt-1">
            {state.contacts.length === 0 && data.can_decide_role && (
              <Link href="/team" className="text-xs underline">Open Team to add an approver</Link>
            )}
            {state.contacts.map((c) => {
              const href = typeof window === "undefined" ? null : whatsappLink(c.phone, shareText());
              return href ? (
                <a key={c.id} href={href} target="_blank" rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border bg-white px-2 py-1 text-xs">
                  <MessageCircle className="h-3.5 w-3.5" /> WhatsApp {c.full_name}
                </a>
              ) : (
                <span key={c.id} className="rounded-md border bg-white px-2 py-1 text-xs text-muted-foreground">
                  {c.full_name} — no phone on file.{" "}
                  {data.can_decide_role
                    ? <Link href="/team" className="underline">Add it in Team</Link>
                    : "A manager can add it in Team"}
                </span>
              );
            })}
          </div>
        </div>
      )}

      <Button size="sm" variant="outline" onClick={copyLink}>
        <Link2 className="h-4 w-4 mr-1" /> Copy link for WhatsApp
      </Button>

      {r.status === "submitted" && !paidEarlier && data.can_decide_role && (
        r.decision_block ? (
          <p className="text-xs text-muted-foreground">{r.decision_block}.</p>
        ) : (
          <div className="border-t pt-2 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {[
                { value: false, name: "Go ahead without PO", hint: "Small vendor or job. This approval is enough." },
                { value: true, name: "Issue a purchase order", hint: "Larger vendor or job. PO goes out before billing." },
              ].map((o) => (
                <button key={String(o.value)} type="button" aria-pressed={poRequired === o.value} onClick={() => setPoRequired(o.value)}
                  className={cn("rounded-md border p-2 text-left", poRequired === o.value && "border-2 border-teal-700 bg-teal-50")}>
                  <div className="text-sm font-medium">{o.name}</div>
                  <div className="text-xs text-muted-foreground">{o.hint}</div>
                </button>
              ))}
            </div>
            <Textarea rows={2} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Reason (needed to reject)" />
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} className="bg-green-600 hover:bg-green-700"
                onClick={() => decide({ action: "approve", po_required: poRequired }, "Approved")}>
                {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Approve
              </Button>
              <Button size="sm" variant="outline" disabled={busy || !rejectReason.trim()}
                onClick={() => decide({ action: "reject", rejection_reason: rejectReason.trim() }, "Rejected")}>
                Reject
              </Button>
            </div>
          </div>
        )
      )}

      {r.status === "rejected" && !paidEarlier && r.can_change && (
        <div className="border-t pt-2 space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <Input type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
            <Input className="col-span-2" value={purpose} onChange={(e) => setPurpose(e.target.value)} aria-label="What it is for" />
          </div>
          <Button size="sm" disabled={busy || !(Number(amount) > 0) || purpose.trim().length < 3}
            onClick={() => change({ action: "resubmit", amount: Number(amount), purpose: purpose.trim() }, "Sent again")}>
            Send again
          </Button>
        </div>
      )}

      {["submitted", "rejected"].includes(r.status) && r.can_change && (
        <button type="button" disabled={busy} className="block text-xs text-muted-foreground underline"
          onClick={() => change({ action: "withdraw" }, "Withdrawn")}>
          Withdraw, no longer needed
        </button>
      )}
    </div>
  );
}

function AddSpendForm({
  data,
  issueId,
  defaultPurpose,
  onClose,
  onSaved,
}: {
  data: SpendData;
  issueId: string;
  defaultPurpose: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [vendor, setVendor] = useState(NO_VENDOR);
  const [vendorName, setVendorName] = useState("");
  const [amount, setAmount] = useState("");
  const [purpose, setPurpose] = useState(defaultPurpose);
  const [companyId, setCompanyId] = useState(data.default_company_id ?? (data.companies.length === 1 ? data.companies[0].id : ""));
  const [department, setDepartment] = useState<string>("maintenance");
  const [po, setPo] = useState("no");
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const ready = Number(amount) > 0 && purpose.trim().length >= 3 && !!companyId;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/facility/issues/${issueId}/spend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Number(amount),
          purpose: purpose.trim(),
          company_id: companyId,
          department,
          vendor_id: vendor !== NO_VENDOR && vendor !== OTHER_VENDOR ? vendor : null,
          vendor_name: vendor === OTHER_VENDOR ? vendorName.trim() : null,
          po_suggested: po === "yes",
          confirm_duplicate: !!duplicate,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json.duplicate) {
        setDuplicate(json.duplicate);
        return;
      }
      if (!res.ok) {
        toast.error(json.error ?? "Could not send");
        return;
      }
      toast.success(`Sent for approval as ${json.data.pr_number}`);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-md border p-3 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="spend-amount">Estimated amount (₹)</Label>
          <Input id="spend-amount" type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Vendor</Label>
          <Select value={vendor} onValueChange={setVendor}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_VENDOR}>No vendor / not decided</SelectItem>
              <SelectItem value={OTHER_VENDOR}>Not in the list — type the name</SelectItem>
              {data.vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      {vendor === OTHER_VENDOR && (
        <div className="space-y-1">
          <Input value={vendorName} onChange={(e) => setVendorName(e.target.value)} placeholder="Vendor name" aria-label="Vendor name" />
          <p className="text-xs text-muted-foreground">Office admin, manager or admin adds them to the vendor list before the bill is paid.</p>
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor="spend-purpose">What is it for</Label>
        <Input id="spend-purpose" value={purpose} maxLength={300} onChange={(e) => setPurpose(e.target.value)} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="space-y-1">
          <Label>Company paying</Label>
          <Select value={companyId} onValueChange={setCompanyId}>
            <SelectTrigger className="w-full"><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent>
              {data.companies.map((c) => <SelectItem key={c.id} value={c.id}>{c.brand_name || c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Budget</Label>
          <Select value={department} onValueChange={setDepartment}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {SPEND_DEPARTMENTS.map((d) => <SelectItem key={d} value={d}>{PROCUREMENT_DEPARTMENT_LABELS[d]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Purchase order</Label>
          <Select value={po} onValueChange={setPo}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="no">Not needed</SelectItem>
              <SelectItem value="yes">Needed</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      {duplicate && (
        <p className="text-sm text-amber-700">{duplicate} is already open on this ticket. Send again only if this is a different spend.</p>
      )}
      <div className="flex gap-2">
        <Button size="sm" disabled={!ready || saving} onClick={save}>
          {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
          {duplicate ? "Send anyway" : "Send for approval"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}

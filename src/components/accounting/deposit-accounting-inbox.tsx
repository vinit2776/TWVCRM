"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import {
  Upload, Loader2, ExternalLink, RotateCcw, CheckCircle2, ShieldAlert, Mail,
  ChevronDown, ChevronRight, ArrowUpDown, Link2, Banknote, FileWarning,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, formatCurrency } from "@/lib/utils";
import { depositReceiptHref } from "@/lib/deposit-receipt-files";
import { paymentProofHref } from "@/lib/payment-proof-files";
import { tallyCopyText } from "@/lib/deposit-receipt-email";
import { DepositReceiptDialog } from "./deposit-receipt-dialog";
import { ShowingOnly } from "./showing-only";
import { DEPOSIT_TOPUP_CATEGORY_LABELS, type DepositInboxRow } from "@/types";
import { QueryThreadPanel } from "@/components/queries/query-thread-panel";
import { InboxQueryButton } from "@/components/queries/inbox-query-button";

interface Props {
  currentUserRole: string;
  /** Fired whenever the open count changes, so the parent tab badge stays in sync. */
  onOpenCountChange?: (count: number) => void;
  /** Set when arriving from a search result. */
  initialTab?: "open" | "closed";
  initialSearch?: string;
}

/** Legacy proposals sometimes have deposit_payment_status='paid' with no amount ever recorded — never show ₹0. */
function amountLabel(amount: number | null) {
  return amount == null ? "amount not on file" : formatCurrency(amount);
}

export function DepositAccountingInbox({ currentUserRole, onOpenCountChange, initialTab = "open", initialSearch = "" }: Props) {
  const [subTab, setSubTab] = useState<"open" | "closed">(initialTab);
  const [oldestFirst, setOldestFirst] = useState(false);
  const [rows, setRows] = useState<DepositInboxRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<DepositInboxRow | null>(null);
  const [emailTarget, setEmailTarget] = useState<DepositInboxRow | null>(null);
  const [reopenTarget, setReopenTarget] = useState<DepositInboxRow | null>(null);
  const [search, setSearch] = useState(initialSearch);
    const [expanded, setExpanded] = useState<string | null>(null);
  // Separate from `expanded` so opening a query thread doesn't collapse the
  // verification details someone is reading while they type the question.
  const [queryOpen, setQueryOpen] = useState<string | null>(null);

  const load = useCallback(async (tab: "open" | "closed", q: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/accounting/inbox/deposits?tab=${tab}&q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error("Failed to load");
      const data = await res.json();
      setRows(data.rows);
      if (typeof data.open_count === "number") onOpenCountChange?.(data.open_count);
    } catch {
      toast.error("Could not load the deposits inbox");
    } finally {
      setLoading(false);
    }
  }, [onOpenCountChange]);

  useEffect(() => { load(subTab, search); }, [subTab, search, load]);

  const isAdmin = currentUserRole === "admin";

  return (
    <div>
      <div className="flex items-center gap-2 mb-4 flex-wrap">
        <Button
          size="sm"
          variant={subTab === "open" ? "default" : "outline"}
          onClick={() => setSubTab("open")}
        >
          Pending
        </Button>
        <Button
          size="sm"
          variant={subTab === "closed" ? "default" : "outline"}
          onClick={() => setSubTab("closed")}
        >
          Accounted
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="gap-1.5"
          onClick={() => setOldestFirst((v) => !v)}
        >
          <ArrowUpDown className="h-3.5 w-3.5" />
          {oldestFirst ? "Oldest first" : "Newest first"}
        </Button>
        {search && <ShowingOnly term={search} onClear={() => setSearch("")} />}
      </div>

      {loading && rows === null ? (
        <p className="text-sm text-muted-foreground py-8 text-center">Loading…</p>
      ) : !rows || rows.length === 0 ? (
        <div className="text-center py-12 border rounded-lg border-dashed">
          <CheckCircle2 className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">
            {subTab === "open" ? "No deposits waiting to be accounted." : "Nothing accounted yet."}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {(oldestFirst ? [...rows].reverse() : rows).map((row) => {
            const key = `${row.kind}-${row.id}`;
            const isOpen = expanded === key;
            return (
              <div key={key} className="rounded-lg border">
                <div className="flex items-center justify-between gap-4 p-3">
                  <button
                    className="min-w-0 flex items-start gap-2 text-left"
                    onClick={() => setExpanded(isOpen ? null : key)}
                    aria-expanded={isOpen}
                  >
                    {isOpen
                      ? <ChevronDown className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
                      : <ChevronRight className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm truncate">{row.party_name}</span>
                        <Badge
                          variant="outline"
                          className={row.kind === "topup"
                            ? "text-xs border-purple-300 bg-purple-50 text-purple-700"
                            : "text-xs border-violet-300 bg-violet-50 text-violet-700"}
                        >
                          {row.kind === "deposit" ? "Security deposit" : row.kind === "part" ? `Deposit · Part ${row.part_seq} of ${row.parts_known}` : "Top-up"}
                        </Badge>
                        {row.kind === "part" && row.is_final && (
                          <Badge variant="outline" className="text-xs border-green-300 bg-green-50 text-green-700">Final · deposit complete</Badge>
                        )}
                        {row.category && (
                          <Badge variant="outline" className="text-xs">
                            {DEPOSIT_TOPUP_CATEGORY_LABELS[row.category]}
                          </Badge>
                        )}
                        {row.collection_method && (
                          <Badge variant="outline" className="text-xs gap-1">
                            {row.collection_method === "razorpay"
                              ? <><Link2 className="h-3 w-3" /> Razorpay</>
                              : <><Banknote className="h-3 w-3" /> Manual</>}
                          </Badge>
                        )}
                      </span>
                      <span className="block text-xs text-muted-foreground mt-0.5">
                        {[row.contract_number, row.proposal_number].filter(Boolean).join(" · ") || "—"}
                        {row.contact_name && row.contact_name !== row.party_name ? ` · ${row.contact_name}` : ""}
                        {row.payment_reference ? ` · Ref: ${row.payment_reference}` : ""}
                        {" · "}{row.paid_at ? formatDate(row.paid_at) : (
                          <span className="text-amber-600">date not on file</span>
                        )}
                      </span>
                      {row.internal_note && (
                        <span className="block text-xs text-muted-foreground mt-0.5 italic truncate" title={row.internal_note}>
                          {row.internal_note}
                        </span>
                      )}
                      {subTab === "closed" && row.accounted_at && (
                        <span className="block text-[11px] text-green-700 mt-0.5">
                          Accounted by {row.accounted_by_name || "—"} on {formatDate(row.accounted_at)}
                        </span>
                      )}
                    </span>
                  </button>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-right">
                      <span className={row.amount == null ? "block text-xs text-amber-600 italic" : "block font-semibold text-sm"}>
                        {amountLabel(row.amount)}
                      </span>
                      {row.kind === "part" && row.expected_amount != null && (
                        <span className="block text-[11px] text-muted-foreground">
                          received now · {formatCurrency(row.received_to_date ?? 0)} of {formatCurrency(row.expected_amount)}
                        </span>
                      )}
                      {row.kind !== "part" && row.amount == null && row.expected_amount != null && (
                        <span className="block text-[11px] text-muted-foreground">
                          expected {formatCurrency(row.expected_amount)}
                        </span>
                      )}
                    </span>
                    <InboxQueryButton
                      open={queryOpen === key}
                      openCount={row.open_query_count ?? 0}
                      onToggle={() => setQueryOpen(queryOpen === key ? null : key)}
                      title={`Raise or answer a question about this ${row.kind === "topup" ? "top-up" : "deposit"}`}
                    />
                    {subTab === "open" ? (
                      <Button size="sm" variant="outline" className="gap-1.5 h-8" onClick={() => setUploadTarget(row)}>
                        <Upload className="h-3.5 w-3.5" /> Upload Receipt
                      </Button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        {row.proof_path && (
                          <Button size="sm" variant="ghost" className="h-8 gap-1" asChild>
                            <a href={depositReceiptHref(row.kind, row.id)}>
                              <ExternalLink className="h-3.5 w-3.5" /> Receipt
                            </a>
                          </Button>
                        )}
                        {isAdmin && (
                          <Button
                            size="sm" variant="ghost"
                            className="h-8 gap-1 text-amber-700 hover:text-amber-800"
                            onClick={() => setReopenTarget(row)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Reopen
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                {subTab === "open" && (
                  <div className="mx-3 mb-3 rounded-md border border-teal-200 bg-teal-50 px-3 py-2 text-xs">
                    <strong>What to do:</strong> make the receipt voucher in Tally for{" "}
                    {row.amount == null ? "this deposit" : formatCurrency(row.amount)}, save it as a PDF, then press Upload Receipt.{" "}
                    <button type="button" className="text-primary underline" onClick={() => copyForTally(row)}>
                      Copy details for Tally
                    </button>
                  </div>
                )}
                {subTab === "closed" && (
                  <div className="mx-3 mb-3 flex flex-wrap items-center gap-2 text-xs">
                    {row.receipt_email ? (
                      <>
                        <Badge variant="outline" className="border-green-300 bg-green-50 text-green-700">Accounted and emailed</Badge>
                        <span className="text-muted-foreground break-all">
                          Sent to {row.receipt_email.to}
                          {row.receipt_email.cc.length > 0 ? `, CC ${row.receipt_email.cc.join(", ")}` : ""}
                          {" · "}{formatDate(row.receipt_email.at)}
                          {row.receipt_email.by_name ? `, by ${row.receipt_email.by_name}` : ""}
                        </span>
                      </>
                    ) : (
                      <>
                        <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">Accounted · customer not told</Badge>
                        <span className="text-muted-foreground">Receipt filed. Nothing was sent from here.</span>
                        {row.proof_path && (
                          <Button size="sm" variant="outline" className="h-7 gap-1" onClick={() => setEmailTarget(row)}>
                            <Mail className="h-3.5 w-3.5" /> Email receipt to customer
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                )}
                {isOpen && <VerificationPanel row={row} />}
                {queryOpen === key && (
                  <div className="border-t px-3 py-2.5">
                    <QueryThreadPanel
                      // A deposit row is a proposal; a top-up is its own table.
                      entityType={row.kind === "topup" ? "deposit_topup" : "proposal_deposit"}
                      entityId={row.kind === "part" ? (row.proposal_id as string) : row.id}
                      onChanged={() => load(subTab, search)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {uploadTarget && (
        <DepositReceiptDialog
          row={uploadTarget}
          mode="upload"
          onClose={() => setUploadTarget(null)}
          onDone={() => { setUploadTarget(null); setSubTab("closed"); if (subTab === "closed") load("closed", search); }}
        />
      )}
      {emailTarget && (
        <DepositReceiptDialog
          row={emailTarget}
          mode="email"
          onClose={() => setEmailTarget(null)}
          onDone={() => { setEmailTarget(null); load(subTab, search); }}
        />
      )}
      {reopenTarget && (
        <ReopenDialog
          row={reopenTarget}
          onClose={() => setReopenTarget(null)}
          onDone={() => { setReopenTarget(null); load(subTab, search); }}
        />
      )}
    </div>
  );
}

async function copyForTally(row: DepositInboxRow) {
  try {
    await navigator.clipboard.writeText(tallyCopyText({
      partyName: row.party_name,
      amount: row.amount,
      paidAt: row.paid_at,
      mode: row.payment_medium ?? null,
      reference: row.payment_reference ?? null,
      proposalNumber: row.proposal_number ?? null,
      contractNumber: row.contract_number ?? null,
    }));
    toast.success("Details copied");
  } catch {
    toast.error("Could not copy. Open the row and copy the details by hand.");
  }
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-xs mt-0.5 break-all">{value}</p>
    </div>
  );
}

/**
 * Everything accounts needs to verify the money actually arrived before
 * booking it — the customer's own payment proof for manual collections, or
 * the Razorpay identifiers for link collections.
 */
function VerificationPanel({ row }: { row: DepositInboxRow }) {
  const notOnFile = <span className="text-amber-600 italic">not on file</span>;

  return (
    <div className="border-t bg-muted/30 px-3 py-3">
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <Field label={row.kind === "part" ? `Received now (Part ${row.part_seq})` : "Amount received"} value={row.amount == null ? notOnFile : formatCurrency(row.amount)} />
        {row.expected_amount != null && (
          <Field label={row.kind === "part" ? "Total deposit expected" : "Deposit required"} value={formatCurrency(row.expected_amount)} />
        )}
        {row.kind === "part" && (
          <>
            <Field label="Received to date" value={formatCurrency(row.received_to_date ?? 0)} />
            <Field label="Balance after this part" value={row.is_final ? "Nil — deposit complete" : formatCurrency(row.balance_after ?? 0)} />
          </>
        )}
        {row.credit_amount != null && (
          <Field
            label="Credit applied"
            value={
              <>
                − {formatCurrency(row.credit_amount)}
                {row.credit_reason && <span className="block text-muted-foreground italic mt-0.5">{row.credit_reason}</span>}
              </>
            }
          />
        )}
        {row.exception_amount != null && (
          <Field
            label="Exception"
            value={
              <>
                {row.exception_amount > 0 ? "+" : "−"} {formatCurrency(Math.abs(row.exception_amount))}
                {row.exception_reason && <span className="block text-muted-foreground italic mt-0.5">{row.exception_reason}</span>}
              </>
            }
          />
        )}
        <Field label="Payment date" value={row.paid_at ? formatDate(row.paid_at) : notOnFile} />
        <Field label="Mode" value={row.payment_medium || notOnFile} />
        <Field label="Reference / UTR" value={row.payment_reference || notOnFile} />
        {row.contract_number && <Field label="Contract" value={row.contract_number} />}
        {row.proposal_number && <Field label="Proposal" value={row.proposal_number} />}
      </div>

      {row.collection_method === "razorpay" && (
        <div className="mt-3 rounded-md border border-blue-200 bg-blue-50 p-2.5">
          <p className="text-[11px] font-semibold text-blue-900 mb-1.5 flex items-center gap-1">
            <Link2 className="h-3 w-3" /> Razorpay payment link
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Payment ID" value={row.payment_reference || notOnFile} />
            <Field label="Link ID" value={row.razorpay_link_id || notOnFile} />
            <Field
              label="Bank settlement"
              value={row.settled_at
                ? <span className="text-green-700 font-medium">{formatDate(row.settled_at)}</span>
                : <span className="text-muted-foreground italic">awaiting settlement</span>}
            />
            {row.settlement_id && <Field label="Settlement ref" value={row.settlement_id} />}
          </div>
          {row.razorpay_link_url && (
            <Button size="sm" variant="outline" className="h-7 gap-1 mt-2 bg-white" asChild>
              <a href={row.razorpay_link_url} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-3 w-3" /> Open in Razorpay
              </a>
            </Button>
          )}
          {!row.settled_at && (
            <p className="text-[11px] text-blue-800/70 mt-2">
              Razorpay settles to bank on a T+2/T+3 cycle. The settlement date appears here
              once the daily recon picks it up.
            </p>
          )}
        </div>
      )}

      {row.collection_method !== "razorpay" && (
        <div className="mt-3">
          {row.payment_proof_url ? (
            <Button size="sm" variant="outline" className="h-8 gap-1.5" asChild>
              <a href={paymentProofHref(row.kind, row.id)} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-3.5 w-3.5" /> View payment proof
              </a>
            </Button>
          ) : (
            <p className="text-xs text-amber-700 flex items-center gap-1.5">
              <FileWarning className="h-3.5 w-3.5 shrink-0" />
              {row.collection_method === "manual"
                ? "No payment proof was attached when this deposit was recorded."
                : "How this deposit was collected was never recorded — verify against the bank statement before booking."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ReopenDialog({ row, onClose, onDone }: {
  row: DepositInboxRow; onClose: () => void; onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    if (!reason.trim()) { toast.error("A reason is required"); return; }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/accounting/inbox/deposits/${row.kind}/${row.id}/account`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not reopen");
      toast.success("Reopened — it's back in the pending list");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not reopen");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-600" /> Reopen Deposit
          </DialogTitle>
          <DialogDescription>
            {row.party_name} · {amountLabel(row.amount)} — this removes the uploaded receipt and moves it back to Pending.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label>Reason for reopening</Label>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this being reopened…" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button variant="destructive" onClick={submit} disabled={submitting}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Reopen"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

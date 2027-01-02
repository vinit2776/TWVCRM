"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Paperclip } from "lucide-react";
import { toast } from "sonner";
import { AttachmentDialog } from "@/components/petty-cash/attachments";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFetch } from "@/hooks/use-fetch";
import { unexplained, buildLedger, ledgerMonth, ledgerTotals, monthOf, slipForNewLine, type LedgerRow } from "@/lib/petty-cash-ledger";
import {
  PC_LINE_KIND_LABELS, lineStatusLabel, canEditLines, canHandleCash, canReview, needsReceiptConfirm, notAcknowledged, slipFigures,
  type PcLineKind, type PcSlip,
} from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";
import { AddLineForm } from "./add-line-form";
import { LineReview } from "./checking";
import { CancelHandover, ReopenLine } from "./corrections";
import { VoucherFill, UseAgain, send, slipSubtitle, useRefetchOn, type SlipViewer } from "./shared";

interface Book { viewer: SlipViewer; today: string; slips: PcSlip[] }

const STATUS_TONE = {
  draft: "bg-orange-100 text-orange-800", sent: "bg-blue-100 text-blue-800",
  accepted: "bg-green-100 text-green-800", sent_back: "bg-red-100 text-red-800",
} as const;

export const signed = (n: number) => `${n < 0 ? "−" : ""}${formatCurrency(Math.abs(n))}`;

export const balanceWords = (balance: number, mine: boolean) =>
  balance > 0 ? (mine ? "cash in your hand" : "cash with them")
    : balance < 0 ? (mine ? "company owes you" : "company owes them") : "all settled";

const monthLabel = (month: string) =>
  new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

const shift = (month: string, by: number) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};

/**
 * One person's cash book. Without `person` it is the reader's own.
 * `version` changes when something elsewhere on the page changed the data.
 */
export function LedgerBook({ person, version, onChanged }: { person?: string; version?: unknown; onChanged?: () => void }) {
  const { data, error, refetch } = useFetch<Book | null>("/api/petty-cash/slips/ledger", {
    params: person ? { person } : {},
    initialData: null,
    select: (json) => json as unknown as Book,
  });
  useRefetchOn(version, refetch);
  const [month, setMonth] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ slipId: string; kind: PcLineKind; madeClaim: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  if (error) return <p className="text-sm text-red-600">Could not load the cash book: {error}</p>;
  if (!data) return <div className="h-32 animate-pulse rounded-lg bg-muted" />;

  const { viewer, today, slips } = data;
  const mine = !person || person === viewer.id;
  const rows = buildLedger(slips);
  const totals = ledgerTotals(rows);
  const thisMonth = monthOf(new Date().toISOString());
  const shown = month ?? thisMonth;
  const page = ledgerMonth(rows, shown);
  const pageTotals = ledgerTotals(page.rows);
  const open = rows.find((r) => r.key === openKey) ?? null;
  const drafts = slips.filter((s) => s.lines.some((l) => l.status === "draft") && canEditLines(viewer.role, viewer.id, s).ok);
  const draftLines = drafts.flatMap((s) => s.lines.filter((l) => l.status === "draft"));
  const toConfirm = slips.filter((s) => notAcknowledged(s));
  const overdue = slips.map((s) => ({ s, f: slipFigures(s, today) })).filter((x) => x.f.overdue);
  const addingSlip = slips.find((s) => s.id === adding?.slipId) ?? null;
  // Offered only while the book says cash is actually held.
  const canReturn = totals.balance > 0 && !!slipForNewLine(slips, true);
  // Accounts may enter for someone, on cash that person already has or a claim they opened.
  const canAdd = mine || (canHandleCash(viewer.role) && !!slipForNewLine(slips));

  const changed = () => { refetch(); onChanged?.(); };
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); toast.success(done); changed(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  };

  const startAdding = async (kind: PcLineKind) => {
    const target = slipForNewLine(slips, kind === "return");
    if (target) return setAdding({ slipId: target.id, kind, madeClaim: false });
    setBusy(true);
    try {
      // Nothing is being held, so this is the person's own money.
      const res = await send<{ data: { id: string } }>("/api/petty-cash/slips/claims", "POST", { purpose: "Paid from own money" });
      setAdding({ slipId: res.data.id, kind, madeClaim: true });
      changed();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not start the expense"); }
    finally { setBusy(false); }
  };

  const stopAdding = async (saved: boolean) => {
    const abandoned = !saved && adding?.madeClaim ? adding.slipId : null;
    setAdding(null);
    if (abandoned) {
      // Leave no empty record behind. If a line did get saved, the server refuses and it stays.
      await send(`/api/petty-cash/slips/${abandoned}`, "PATCH", { action: "cancel" }).catch(() => null);
    }
    changed();
  };

  const submit = () => run(async () => {
    for (const s of drafts) {
      await send(`/api/petty-cash/slips/${s.id}/send`, "POST", { received: needsReceiptConfirm(s, viewer.id) });
    }
  }, "Submitted to Accounts.");

  const unconfirmedDrafts = drafts.filter((s) => needsReceiptConfirm(s, viewer.id));

  return (
    <div className="space-y-3">
      <Card><CardContent className="pt-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">{mine ? "Your balance" : "Balance"}</p>
          <p className="text-3xl font-bold">{formatCurrency(Math.abs(totals.balance))}</p>
          <p className="text-xs text-muted-foreground">{balanceWords(totals.balance, mine)}</p>
        </div>
        {canAdd && (
          <div className="flex flex-wrap gap-2">
            <Button variant={mine ? "default" : "outline"} disabled={busy} onClick={() => startAdding("bill")}>{mine ? "+ Add expense" : "+ Add expense for them"}</Button>
            {canReturn && <Button variant="outline" disabled={busy} onClick={() => startAdding("return")}>Return cash</Button>}
          </div>
        )}
      </CardContent></Card>

      {mine && toConfirm.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Did you get {formatCurrency(s.amount)} for {s.purpose}?
          <Button size="sm" disabled={busy}
            onClick={() => run(() => send(`/api/petty-cash/slips/${s.id}`, "PATCH", { action: "confirm" }), "Thank you, recorded.")}>
            Yes, I received {formatCurrency(s.amount)}
          </Button>
        </div>
      ))}
      {overdue.map(({ s, f }) => (
        <p key={s.id} className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {formatCurrency(f.toSend)} from {formatDate(s.given_at!)} was due by {formatDate(s.due_date)}. Add the expense{canReturn ? " or return the cash" : ""}.
        </p>
      ))}

      <div className="flex items-center justify-end gap-2 text-sm">
        <Button size="icon" variant="outline" className="h-7 w-7" aria-label="Earlier month" onClick={() => setMonth(shift(shown, -1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="min-w-[9rem] text-center font-medium">{monthLabel(shown)}</span>
        <Button size="icon" variant="outline" className="h-7 w-7" aria-label="Later month" disabled={shown >= thisMonth} onClick={() => setMonth(shift(shown, 1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <Card><CardContent className="p-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead><TableHead>Particulars</TableHead><TableHead>Status</TableHead>
              <TableHead className="bg-green-100 text-right text-green-800">Debit (given)</TableHead>
              <TableHead className="bg-orange-100 text-right text-orange-800">Credit (spent/returned)</TableHead>
              <TableHead className="text-right">Balance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell /><TableCell className="text-muted-foreground">Balance brought forward</TableCell><TableCell /><TableCell /><TableCell />
              <TableCell className="text-right tabular-nums">{signed(page.opening)}</TableCell>
            </TableRow>
            {page.rows.map((r) => <Row key={r.key} row={r} mine={mine} viewer={viewer} onOpen={() => setOpenKey(r.key)} />)}
            {page.rows.length === 0 && (
              <TableRow><TableCell colSpan={6} className="py-6 text-center text-muted-foreground">Nothing in {monthLabel(shown)}.</TableCell></TableRow>
            )}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell /><TableCell>Total for the month</TableCell><TableCell />
              <TableCell className="text-right tabular-nums">{formatCurrency(pageTotals.debit)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCurrency(pageTotals.credit)}</TableCell>
              <TableCell className="text-right tabular-nums">{signed(page.rows.length ? page.rows[page.rows.length - 1].balance : page.opening)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </CardContent></Card>
      <p className="text-xs text-muted-foreground">Press any line to see the bill and notes.</p>

      {draftLines.length > 0 && (
        <div className="sticky bottom-0 z-10 space-y-2 rounded-md border-2 border-orange-500 bg-orange-50 p-3 shadow-md">
          <p className="text-sm text-orange-900">
            <strong>{draftLines.length} not sent.</strong> Accounts will not check {draftLines.length === 1 ? "it" : "them"} until {mine ? "you press" : "someone presses"} Submit.
            {unconfirmedDrafts.length > 0 && ` Submitting also confirms you received ${formatCurrency(unconfirmedDrafts.reduce((t, s) => t + s.amount, 0))}. If you did not, do not submit: tell Accounts.`}
          </p>
          <Button className="w-full h-auto whitespace-normal py-2" disabled={busy} onClick={submit}>
            Submit {draftLines.length} item{draftLines.length === 1 ? "" : "s"} ({formatCurrency(draftLines.reduce((t, l) => t + l.amount, 0))}) to Accounts
          </Button>
        </div>
      )}

      <Dialog open={!!adding} onOpenChange={(o) => { if (!o) stopAdding(false); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{adding?.kind === "return" ? "Return cash" : "Add expense"}</DialogTitle>
            <DialogDescription>It goes to Accounts as soon as you send it, and cannot be edited after that.</DialogDescription>
          </DialogHeader>
          {addingSlip ? (
            <AddLineForm slip={addingSlip} initialKind={adding!.kind} canReturn={canReturn && unexplained(addingSlip) > 0} confirmFirst={needsReceiptConfirm(addingSlip, viewer.id)}
              onDone={() => stopAdding(true)} onClose={() => stopAdding(false)} />
          ) : <div className="h-24 animate-pulse rounded-lg bg-muted" />}
        </DialogContent>
      </Dialog>

      {open && <Details row={open} viewer={viewer} today={today} onClose={() => setOpenKey(null)} onChanged={changed} />}
    </div>
  );
}

/** "by Name · 31 Dec 2026", once someone has approved or rejected the line. */
const reviewedText = (l: { status: string; reviewed_by_name?: string | null; reviewed_at?: string | null }) =>
  (l.status === "accepted" || l.status === "sent_back") && l.reviewed_at
    ? `by ${l.reviewed_by_name ?? "unknown"} · ${formatDate(l.reviewed_at)}`
    : "";

function Row({ row, mine, viewer, onOpen }: { row: LedgerRow; mine: boolean; viewer: SlipViewer; onOpen: () => void }) {
  const { line, slip } = row;
  const toReview = line?.status === "sent" && !line.needs_approval && canReview(viewer.role, viewer.id, slip).ok;
  return (
    <TableRow className={`cursor-pointer ${!row.counted ? "bg-red-50" : row.debit ? "bg-green-50" : "bg-orange-50"}`} onClick={onOpen}>
      <TableCell className={`whitespace-nowrap border-l-4 align-top ${!row.counted ? "border-l-red-600" : row.debit ? "border-l-green-600" : "border-l-orange-500"}`}>{formatDate(row.at)}</TableCell>
      <TableCell className="align-top">
        <button type="button" className="text-left" onClick={onOpen}>
          {mine || line ? row.text : row.text.replace("to you", "to them")}
        </button>
        {line && line.attachment_count > 0 && <Paperclip className="ml-1 inline h-3 w-3 text-muted-foreground" aria-label="Has a bill" />}
        {line?.head_name && line.status === "accepted" && <p className="text-xs text-muted-foreground">Head: {line.head_name}</p>}
        {!row.counted && <p className="text-xs text-red-700">Rejected because: {line?.review_note ?? "no reason recorded"} · not counted in the balance</p>}
        {!line && slip.kind === "cash" && slip.status === "with_person" && row.debit === slip.amount && (
          <p className="text-xs text-muted-foreground">Submit bills by {formatDate(slip.due_date)}</p>
        )}
        {line?.status === "accepted" && line.kind !== "return" && !line.voucher_no && canHandleCash(viewer.role) && (
          <p className="text-xs font-medium text-amber-700">Voucher number missing. Press to add it.</p>
        )}
        {toReview && <p className="text-xs font-medium">Press to approve or reject</p>}
      </TableCell>
      <TableCell className="whitespace-nowrap align-top">
        {line && <Badge variant="secondary" className={`text-xs ${STATUS_TONE[line.status]}`}>{lineStatusLabel(line)}</Badge>}
        {line && reviewedText(line) && <p className="mt-0.5 text-xs text-muted-foreground">{reviewedText(line)}</p>}
        {line?.approved_at && <p className="mt-0.5 text-xs text-muted-foreground">Spend approved by {line.approved_by_name ?? "unknown"} · {formatDate(line.approved_at)}</p>}
      </TableCell>
      <TableCell className="text-right align-top font-semibold tabular-nums text-green-700">{row.debit ? formatCurrency(row.debit) : ""}</TableCell>
      <TableCell className={`text-right align-top tabular-nums font-semibold ${row.counted ? "text-orange-700" : "line-through text-red-800"}`}>{row.credit ? formatCurrency(row.credit) : ""}</TableCell>
      <TableCell className="text-right align-top tabular-nums">{signed(row.balance)}</TableCell>
    </TableRow>
  );
}

function Details({ row, viewer, today, onClose, onChanged }: {
  row: LedgerRow; viewer: SlipViewer; today: string; onClose: () => void; onChanged: () => void;
}) {
  const [proof, setProof] = useState(false);
  const { slip, line } = row;
  const draft = line?.status === "draft" && canEditLines(viewer.role, viewer.id, slip).ok;
  const reviewable = line?.status === "sent" ? canReview(viewer.role, viewer.id, slip) : null;
  const hasProof = !!line && (line.kind === "bill" || line.kind === "payment_proof");

  const remove = async () => {
    if (!line || !window.confirm(`Remove "${line.description}" (${formatCurrency(line.amount)})?`)) return;
    try {
      await send(`/api/petty-cash/slips/${slip.id}/lines/${line.id}`, "DELETE");
      onClose();
      onChanged();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not remove"); }
  };

  return (
    <>
      <Dialog open onOpenChange={(o) => { if (!o && !proof) onClose(); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{row.text}</DialogTitle>
            <DialogDescription>{formatDate(row.at)} · {formatCurrency(row.debit || row.credit)} {row.debit ? "debit" : "credit"}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1 text-sm">
            {line ? (
              <>
                <p><span className="text-muted-foreground">Status:</span> {lineStatusLabel(line)}{reviewedText(line) ? ` ${reviewedText(line)}` : ""}</p>
                <p><span className="text-muted-foreground">Type:</span> {PC_LINE_KIND_LABELS[line.kind]}</p>
                {line.head_name && <p><span className="text-muted-foreground">Head:</span> {line.head_name}{line.voucher_no ? ` · Tally ${line.voucher_no}` : ""}</p>}
                {line.no_bill_reason && <p><span className="text-muted-foreground">Why no bill:</span> {line.no_bill_reason}</p>}
                {line.reference && <p><span className="text-muted-foreground">Transfer ref:</span> {line.reference}</p>}
                {line.added_by_name && <p className="text-amber-700">Added by {line.added_by_name} on their behalf</p>}
                {line.reused_from_id && <p className="text-muted-foreground">Used again from a rejected line.</p>}
                {line.status === "sent_back" && <p className="text-red-700">Rejected because: {line.review_note ?? "no reason recorded"}</p>}
              </>
            ) : <p className="text-muted-foreground">{slipSubtitle(slip)}</p>}
            {!line && slip.reference && <p><span className="text-muted-foreground">Reference:</span> {slip.reference}</p>}
            {!line && slip.status === "with_person" && slipFigures(slip, today).overdue && <p className="text-red-700">Past the date to submit.</p>}
          </div>
          {hasProof && (
            line!.attachment_count > 0 || draft
              ? <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setProof(true)}>
                  <Paperclip className="h-3 w-3 mr-1" />{line!.attachment_count > 0 ? `View the bill (${line!.attachment_count})` : "Add photo"}
                </Button>
              : <p className="text-sm text-amber-700">Nothing is attached.</p>
          )}
          {line && <UseAgain slip={slip} line={line} viewer={viewer} onChanged={() => { onClose(); onChanged(); }} />}
          {draft && <Button variant="outline" size="sm" className="justify-self-start text-red-600" onClick={remove}>Remove</Button>}
          {line && reviewable && (reviewable.ok
            ? <LineReview slip={slip} line={line} onChanged={() => { onClose(); onChanged(); }} />
            : <p className="text-sm text-muted-foreground">{reviewable.reason}</p>)}
          {line?.status === "accepted" && line.kind !== "return" && !line.voucher_no && canHandleCash(viewer.role) && (
            <VoucherFill lineId={line.id} onChanged={() => { onClose(); onChanged(); }} />
          )}
          {line?.status === "accepted" && <ReopenLine slip={slip} line={line} viewer={viewer} onChanged={() => { onClose(); onChanged(); }} />}
          {!line && row.key.startsWith("given:") && <CancelHandover slip={slip} viewer={viewer} onChanged={() => { onClose(); onChanged(); }} />}
        </DialogContent>
      </Dialog>
      {proof && line && (
        <AttachmentDialog
          open
          onOpenChange={(o) => { if (!o) { setProof(false); onChanged(); } }}
          title={line.description}
          description="The bill, or a screenshot of the payment."
          target={{ slipLineId: line.id }}
          canAdd={draft}
          canRemove={() => draft}
          addLabel="Add a photo or PDF"
          emptyText="Nothing is attached to this line."
        />
      )}
    </>
  );
}

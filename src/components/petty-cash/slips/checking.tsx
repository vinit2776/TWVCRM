"use client";

import { useState } from "react";
import { Paperclip } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AttachmentDialog } from "@/components/petty-cash/attachments";
import { useFetch } from "@/hooks/use-fetch";
import {
  PC_LINE_KIND_LABELS, PC_SLIP_METHODS, PC_SLIP_METHOD_LABELS, amountOwed, canReview,
  type PcHead, type PcSlip, type PcSlipLine, type PcSlipMethod,
} from "@/lib/petty-cash-slips";
import { personKey, unexplained } from "@/lib/petty-cash-ledger";
import { formatCurrency } from "@/lib/utils";
import { SlipProgress, SlipStatusChips, send, type SlipsResponse } from "./shared";

interface Props { data: SlipsResponse; onChanged: () => void }

const say = (e: unknown) => toast.error(e instanceof Error ? e.message : "Something went wrong");

export function useHeads() {
  return useFetch<PcHead[]>("/api/petty-cash/heads", { initialData: [] });
}

/** Accepted spends not yet entered in Tally (returned money needs no voucher line here). */
export function postable(slips: PcSlip[]) {
  return slips.flatMap((slip) => slip.lines
    .filter((l) => l.status === "accepted" && l.kind !== "return" && !l.voucher_no)
    .map((line) => ({ slip, line })));
}

const Empty = ({ children }: { children: React.ReactNode }) => (
  <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">{children}</CardContent></Card>
);

/* ─────────────── Accept or reject one line ─────────────── */

export function LineReview({ slip, line, onChanged }: { slip: PcSlip; line: PcSlipLine; onChanged: () => void }) {
  const heads = useHeads();
  const [head, setHead] = useState("");
  const [adding, setAdding] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const isReturn = line.kind === "return";
  const waitingApproval = !!line.needs_approval;

  const review = async (body: object, done: string) => {
    setBusy(true);
    try {
      await send(`/api/petty-cash/slips/${slip.id}/lines/${line.id}/review`, "POST", body);
      toast.success(done);
      setRejecting(false);
      setNote("");
      onChanged();
    } catch (e) { say(e); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col items-end gap-2">
      {waitingApproval && <p className="text-xs text-purple-800">Waiting for an admin or manager to approve it before it can be accounted.</p>}
      {!isReturn && !waitingApproval && (
        <select
          aria-label={`Accounting head for ${line.description}`}
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={head}
          onChange={(e) => e.target.value === "__new" ? setAdding(true) : setHead(e.target.value)}
        >
          <option value="">Accounted under which head?</option>
          {heads.data.filter((h) => h.is_active).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          <option value="__new">+ Add a new head…</option>
        </select>
      )}
      <div className="flex gap-2">
        {!waitingApproval && <Button size="sm" disabled={busy || (!isReturn && !head)} onClick={() => review({ accept: true, head_id: head }, "Approved.")}>
          {isReturn ? "I received this money back" : "Approve"}
        </Button>}
        <Button size="sm" variant="outline" className="text-red-600" disabled={busy} onClick={() => { setNote(""); setRejecting(true); }}>
          {isReturn ? "Not received" : "Reject"}
        </Button>
      </div>
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this line</DialogTitle>
            <DialogDescription>{slip.person_name} reads your reason. The line stays on record; they can use it again as a new one.</DialogDescription>
          </DialogHeader>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. The photo is unreadable" />
          <Button variant="destructive" disabled={busy || note.trim().length < 3}
            onClick={() => review({ accept: false, note: note.trim() }, "Rejected.")}>Reject</Button>
        </DialogContent>
      </Dialog>
      <HeadDialog open={adding} onClose={() => setAdding(false)}
        onSaved={(id) => { if (id) setHead(id); setAdding(false); heads.refetch(); }} />
    </div>
  );
}

/* ─────────────── To check ─────────────── */

export function CheckQueue({ data, onChanged }: Props) {
  const [proof, setProof] = useState<PcSlipLine | null>(null);
  const waiting = data.slips.filter((s) => s.lines.some((l) => l.status === "sent"));

  if (!waiting.length) return <Empty>Nothing is waiting to be checked.</Empty>;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Approve each line under an accounting head, or reject it with a reason. A slip clears by itself once everything given is explained. Entering it in Tally comes afterwards.
      </p>
      {waiting.map((slip) => {
        const allowed = canReview(data.viewer.role, data.viewer.id, slip);
        return (
          <Card key={slip.id}>
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base">{slip.person_name} · {slip.purpose}</CardTitle>
                  <p className="text-xs text-muted-foreground">{slip.slip_number}</p>
                </div>
                <SlipStatusChips slip={slip} today={data.today} />
              </div>
              <SlipProgress slip={slip} today={data.today} />
            </CardHeader>
            <CardContent className="divide-y">
              {!allowed.ok && <p className="text-sm text-muted-foreground py-2">{allowed.reason}</p>}
              {slip.lines.filter((l) => l.status === "sent").map((line) => (
                <div key={line.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                  <div>
                    <p>{line.description} <Badge variant="secondary" className="text-xs">{PC_LINE_KIND_LABELS[line.kind]}</Badge> <strong>{formatCurrency(line.amount)}</strong></p>
                    {line.added_by_name && <p className="text-xs text-amber-700">Added by {line.added_by_name} on their behalf</p>}
                    {line.no_bill_reason && <p className="text-xs text-muted-foreground">Why no bill: {line.no_bill_reason}</p>}
                    {line.reference && <p className="text-xs text-muted-foreground">Transfer ref {line.reference}</p>}
                    {(line.kind === "bill" || line.kind === "payment_proof") && (
                      line.attachment_count > 0
                        ? <Button size="sm" variant="outline" className="h-7 mt-1 text-xs" onClick={() => setProof(line)}><Paperclip className="h-3 w-3 mr-1" />Look at the {line.kind === "bill" ? "bill" : "screenshot"}</Button>
                        : <p className="text-xs text-amber-700">Nothing is attached. Reject it and ask for the photo, or approve if you have seen it.</p>
                    )}
                  </div>
                  {allowed.ok && <LineReview slip={slip} line={line} onChanged={onChanged} />}
                </div>
              ))}
            </CardContent>
          </Card>
        );
      })}

      {proof && (
        <AttachmentDialog open onOpenChange={(o) => !o && setProof(null)} title={proof.description}
          description={`${formatCurrency(proof.amount)} claimed. Check the amount on it.`} target={{ slipLineId: proof.id }}
          canAdd={false} canRemove={() => false} addLabel="" emptyText="Nothing is attached to this line." />
      )}
    </div>
  );
}

/* ─────────────── To pay back ─────────────── */

export function PayBacks({ data, onChanged }: Props) {
  const owed = data.slips.filter((s) => s.status === "to_repay");
  const [method, setMethod] = useState<Record<string, PcSlipMethod>>({});
  const [ref, setRef] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const left = (data.budget?.limit ?? 0) - (data.budget?.used ?? 0);

  const act = async (slip: PcSlip, body: object, done: string) => {
    setBusy(true);
    try {
      await send(`/api/petty-cash/slips/${slip.id}`, "PATCH", body);
      toast.success(done);
      onChanged();
    } catch (e) { say(e); }
    finally { setBusy(false); }
  };

  if (!owed.length) return <Empty>We do not owe anyone.</Empty>;
  const stillHolds = (slip: PcSlip) => data.slips
    .filter((x) => x.id !== slip.id && personKey(x) === personKey(slip))
    .reduce((t, x) => t + unexplained(x), 0);

  return (
    <Card>
      <CardContent className="divide-y pt-4">
        {owed.map((s) => {
          const amount = amountOwed(s);
          const m = method[s.id] ?? "cash";
          const needsApproval = s.payback_approval !== "approved" && amount > left;
          return (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div>
                <p className="font-medium">{s.person_name} — {s.purpose}</p>
                <p className="text-xs text-muted-foreground">
                  {s.slip_number} · {s.kind === "claim" ? "paid from their own money" : `spent more than the ${formatCurrency(s.amount)} given`}
                </p>
                {s.payback_note && <p className="text-xs text-red-600">Admin did not approve: {s.payback_note}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {stillHolds(s) > 0 && (
                  <span className="w-full text-right text-xs text-amber-700">
                    They still hold {formatCurrency(stillHolds(s))} of company cash. Open their cash book before paying.
                  </span>
                )}
                <span className="font-semibold">{formatCurrency(amount)}</span>
                {s.person_id === data.viewer.id ? (
                  <span className="text-xs text-muted-foreground">This is owed to you, so someone else must pay it.</span>
                ) : needsApproval ? (
                  s.payback_approval === "waiting" ? (
                    data.viewer.role === "admin" ? (
                      <>
                        <span className="text-xs text-amber-700">Past the monthly limit.</span>
                        <Button size="sm" disabled={busy} onClick={() => act(s, { action: "approve_payback" }, "Approved. It can be paid now.")}>Approve payment</Button>
                      </>
                    ) : <span className="text-xs text-amber-700">Past the monthly limit. Waiting for admin.</span>
                  ) : (
                    <>
                      <span className="text-xs text-amber-700">Passes the monthly limit by {formatCurrency(amount - Math.max(0, left))}.</span>
                      {/* An admin is the approver, so there is nobody to send it to. */}
                      <Button size="sm" disabled={busy} onClick={() => data.viewer.role === "admin"
                        ? act(s, { action: "ask_payback" }, "Ready for your approval.").then(() => act(s, { action: "approve_payback" }, "Approved. It can be paid now."))
                        : act(s, { action: "ask_payback" }, "Sent to admin.")}>
                        {data.viewer.role === "admin" ? "Approve payment past the limit" : "Send to admin"}
                      </Button>
                    </>
                  )
                ) : (
                  <>
                    <select aria-label="How you are paying" className="h-8 rounded-md border bg-background px-2 text-sm" value={m}
                      onChange={(e) => setMethod({ ...method, [s.id]: e.target.value as PcSlipMethod })}>
                      {PC_SLIP_METHODS.map((x) => <option key={x} value={x}>{PC_SLIP_METHOD_LABELS[x]}</option>)}
                    </select>
                    {m !== "cash" && <Input className="h-8 w-44" placeholder="Transaction reference" value={ref[s.id] ?? ""} onChange={(e) => setRef({ ...ref, [s.id]: e.target.value })} />}
                    <Button size="sm" disabled={busy || (m !== "cash" && !ref[s.id]?.trim())}
                      onClick={() => act(s, { action: "payback", method: m, reference: ref[s.id]?.trim() || undefined }, "Recorded as paid. The slip is cleared.")}>
                      Pay &amp; confirm {formatCurrency(amount)}
                    </Button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

/* ─────────────── To post in Tally ─────────────── */

export function PostTally({ data, onChanged }: Props) {
  const rows = postable(data.slips);
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const [voucher, setVoucher] = useState("");
  const [busy, setBusy] = useState(false);
  const chosen = rows.filter((r) => !skip[r.line.id]);

  const post = async () => {
    setBusy(true);
    try {
      const { posted } = await send<{ posted: number }>("/api/petty-cash/slips/post", "POST", { line_ids: chosen.map((r) => r.line.id), voucher_no: voucher.trim() });
      toast.success(`${posted} line${posted === 1 ? "" : "s"} marked as posted under ${voucher.trim()}.`);
      setVoucher("");
      setSkip({});
      onChanged();
    } catch (e) { say(e); }
    finally { setBusy(false); }
  };

  if (!rows.length) return <Empty>Everything accepted has been posted.</Empty>;

  return (
    <Card>
      <CardContent className="pt-4 space-y-3">
        <p className="text-xs text-muted-foreground">Tick the lines you entered in Tally, type the voucher number, then mark them posted. &quot;Paid from&quot; tells you whether the voucher credits cash or the bank.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="pb-2 w-8" /><th className="pb-2 font-medium">Head</th><th className="pb-2 font-medium">Slip · person</th>
                <th className="pb-2 font-medium">For</th><th className="pb-2 font-medium">Paid from</th><th className="pb-2 font-medium text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ slip, line }) => (
                <tr key={line.id} className="border-b last:border-0">
                  <td className="py-2"><input type="checkbox" aria-label={`Include ${line.description}`} checked={!skip[line.id]} onChange={(e) => setSkip({ ...skip, [line.id]: !e.target.checked })} /></td>
                  <td className="py-2">{line.head_name}</td>
                  <td className="py-2">{slip.slip_number} · {slip.person_name}</td>
                  <td className="py-2">{line.description}</td>
                  <td className="py-2">{(slip.kind === "claim" ? slip.payback_method ?? "cash" : slip.method) === "cash" ? "Cash" : "Bank"}</td>
                  <td className="py-2 text-right font-medium">{formatCurrency(line.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input className="max-w-xs" value={voucher} onChange={(e) => setVoucher(e.target.value)} placeholder="Tally voucher number, e.g. PV-231" />
          <Button disabled={busy || !voucher.trim() || !chosen.length} onClick={post}>Mark {chosen.length} as posted</Button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ─────────────── Accounting heads ─────────────── */

function HeadDialog({ open, head, onClose, onSaved }: { open: boolean; head?: PcHead | null; onClose: () => void; onSaved: (id?: string) => void }) {
  const [name, setName] = useState<string | null>(null);
  const [ledger, setLedger] = useState<string | null>(null);
  const nameValue = name ?? head?.name ?? "";
  const ledgerValue = ledger ?? head?.tally_ledger_name ?? "";
  const close = () => { setName(null); setLedger(null); onClose(); };

  const save = async () => {
    try {
      const body = { name: nameValue.trim(), tally_ledger_name: ledgerValue.trim() };
      if (head) await send("/api/petty-cash/heads", "PATCH", { id: head.id, ...body });
      const created = head ? null : await send<{ data: { id: string } }>("/api/petty-cash/heads", "POST", body);
      toast.success(head ? "Saved." : `${nameValue.trim()} added.`);
      setName(null);
      setLedger(null);
      onSaved(created?.data.id);
    } catch (e) { say(e); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{head ? "Edit accounting head" : "Add an accounting head"}</DialogTitle>
          <DialogDescription>The Tally ledger name can be filled in later.</DialogDescription>
        </DialogHeader>
        <Input value={nameValue} onChange={(e) => setName(e.target.value)} placeholder="Head name, e.g. Staff welfare" aria-label="Head name" />
        <Input value={ledgerValue} onChange={(e) => setLedger(e.target.value)} placeholder="Tally ledger name (optional)" aria-label="Tally ledger name" />
        <Button disabled={nameValue.trim().length < 2} onClick={save}>Save</Button>
      </DialogContent>
    </Dialog>
  );
}

export function Heads() {
  const heads = useHeads();
  const [editing, setEditing] = useState<PcHead | null>(null);
  const [adding, setAdding] = useState(false);

  const toggle = async (h: PcHead) => {
    try {
      await send("/api/petty-cash/heads", "PATCH", { id: h.id, is_active: !h.is_active });
      toast.success(h.is_active ? `${h.name} is hidden from new entries.` : `${h.name} is back in the list.`);
      heads.refetch();
    } catch (e) { say(e); }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground max-w-md">A head that has been used is never deleted, only hidden from new entries, so old records stay correct.</p>
          <Button size="sm" onClick={() => setAdding(true)}>+ Add a head</Button>
        </div>
      </CardHeader>
      <CardContent className="divide-y">
        {heads.data.map((h) => (
          <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div>
              <p>{h.name} {!h.is_active && <Badge variant="secondary" className="text-xs">hidden</Badge>}</p>
              <p className="text-xs text-muted-foreground">
                {h.tally_ledger_name ? `Tally: ${h.tally_ledger_name}` : "Tally ledger name not set"} · {h.lines} line{h.lines === 1 ? "" : "s"}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing(h)}>Edit</Button>
              <Button size="sm" variant="ghost" onClick={() => toggle(h)}>{h.is_active ? "Hide" : "Show again"}</Button>
            </div>
          </div>
        ))}
      </CardContent>
      <HeadDialog open={adding} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); heads.refetch(); }} />
      <HeadDialog open={!!editing} head={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); heads.refetch(); }} />
    </Card>
  );
}

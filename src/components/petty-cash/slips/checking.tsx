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
import { formatCurrency, formatDate } from "@/lib/utils";
import { ReopenLine } from "./corrections";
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

/* ─────────────── To check ─────────────── */

export function CheckQueue({ data, onChanged }: Props) {
  const heads = useHeads();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [proof, setProof] = useState<PcSlipLine | null>(null);
  const [backing, setBacking] = useState<{ slip: PcSlip; line: PcSlipLine } | null>(null);
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const waiting = data.slips.filter((s) => s.lines.some((l) => l.status === "sent"));

  const review = async (slip: PcSlip, line: PcSlipLine, body: object, done: string) => {
    setBusy(true);
    try {
      await send(`/api/petty-cash/slips/${slip.id}/lines/${line.id}/review`, "POST", body);
      toast.success(done);
      setBacking(null);
      setNote("");
      onChanged();
    } catch (e) { say(e); }
    finally { setBusy(false); }
  };

  if (!waiting.length) return <Empty>Nothing is waiting to be checked.</Empty>;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Accept each line under an accounting head, or send it back with a reason. A slip clears by itself once everything given is explained. Entering it in Tally comes afterwards.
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
                        : <p className="text-xs text-amber-700">Nothing is attached. Send it back and ask for the photo, or accept if you have seen it.</p>
                    )}
                  </div>
                  {allowed.ok && (
                    <div className="flex flex-col items-end gap-2">
                      {line.kind !== "return" && (
                        <select
                          aria-label={`Accounting head for ${line.description}`}
                          className="h-8 rounded-md border bg-background px-2 text-sm"
                          value={picked[line.id] ?? ""}
                          onChange={(e) => e.target.value === "__new" ? setAdding(line.id) : setPicked({ ...picked, [line.id]: e.target.value })}
                        >
                          <option value="">Choose accounting head…</option>
                          {heads.data.filter((h) => h.is_active).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                          <option value="__new">+ Add a new head…</option>
                        </select>
                      )}
                      <div className="flex gap-2">
                        <Button size="sm" disabled={busy || (line.kind !== "return" && !picked[line.id])}
                          onClick={() => review(slip, line, { accept: true, head_id: picked[line.id] }, "Accepted.")}>
                          {line.kind === "return" ? "I received this money back" : "Accept"}
                        </Button>
                        <Button size="sm" variant="outline" className="text-red-600" disabled={busy} onClick={() => { setNote(""); setBacking({ slip, line }); }}>
                          {line.kind === "return" ? "Not received" : "Send back"}
                        </Button>
                      </div>
                    </div>
                  )}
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
      <Dialog open={!!backing} onOpenChange={(o) => !o && setBacking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send this line back</DialogTitle>
            <DialogDescription>{backing?.slip.person_name} sees your reason, can remove the line and add it again.</DialogDescription>
          </DialogHeader>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. The photo is unreadable" />
          <Button variant="destructive" disabled={busy || note.trim().length < 3}
            onClick={() => backing && review(backing.slip, backing.line, { accept: false, note: note.trim() }, "Sent back.")}>Send back</Button>
        </DialogContent>
      </Dialog>
      <HeadDialog
        open={!!adding}
        onClose={() => setAdding(null)}
        onSaved={(id) => { if (adding && id) setPicked({ ...picked, [adding]: id }); setAdding(null); heads.refetch(); }}
      />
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

/* ─────────────── Accounted ─────────────── */

export function Accounted({ data, onChanged }: Props) {
  const rows = data.slips.flatMap((slip) => slip.lines.filter((l) => l.status === "accepted").map((line) => ({ slip, line })));
  if (!rows.length) return <Empty>Nothing has been accepted yet.</Empty>;
  const byHead = new Map<string, number>();
  // Returned money is listed, so it can be reopened, but is not a spend.
  for (const { line } of rows.filter((r) => r.line.kind !== "return")) byHead.set(line.head_name ?? "—", (byHead.get(line.head_name ?? "—") ?? 0) + line.amount);

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">By accounting head</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm">
          {[...byHead.entries()].sort((a, b) => b[1] - a[1]).map(([head, total]) => (
            <div key={head} className="flex justify-between"><span>{head}</span><strong>{formatCurrency(total)}</strong></div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="pb-2 font-medium">Slip</th><th className="pb-2 font-medium">Person</th><th className="pb-2 font-medium">For</th>
                <th className="pb-2 font-medium">Head</th><th className="pb-2 font-medium">Proof</th><th className="pb-2 font-medium">Tally</th><th className="pb-2 font-medium text-right">Amount</th><th className="pb-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ slip, line }) => (
                <tr key={line.id} className="border-b last:border-0">
                  <td className="py-2 whitespace-nowrap">{slip.slip_number}{slip.given_at && <span className="block text-xs text-muted-foreground">{formatDate(slip.given_at)}</span>}</td>
                  <td className="py-2">{slip.person_name}</td>
                  <td className="py-2">{line.description}</td>
                  <td className="py-2">{line.head_name}</td>
                  <td className="py-2">{PC_LINE_KIND_LABELS[line.kind]}</td>
                  <td className="py-2">{line.voucher_no ?? <Badge variant="secondary" className="text-xs bg-amber-100 text-amber-800">not posted</Badge>}</td>
                  <td className="py-2 text-right font-medium">{formatCurrency(line.amount)}</td>
                  <td className="py-2 text-right">{slip.paid_back_at && !line.voucher_no && <span className="text-xs text-muted-foreground">paid back</span>}<ReopenLine slip={slip} line={line} viewer={data.viewer} onChanged={onChanged} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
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

"use client";

/**
 * Deposit transfers on the customer's security-deposit card: the history, the
 * admin's approve / reject, and the request dialog with a before-you-send view
 * of where both customers will stand.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DEPOSIT_TRANSFER_STATUS_COLORS, DEPOSIT_TRANSFER_STATUS_LABELS,
  previewTransfer, type DepositTransferStatus, type PoolPosition,
} from "@/lib/deposit-transfer";
import { formatCurrency, formatDate } from "@/lib/utils";

interface TransferRow {
  id: string;
  direction: "in" | "out";
  other_lead_id: string;
  other_name: string;
  amount: number;
  reason: string;
  proof_path: string | null;
  status: DepositTransferStatus;
  requested_at: string;
  requested_by_name: string | null;
  approved_by_name: string | null;
  rejection_reason: string | null;
  can_approve: boolean;
  can_reject: boolean;
}

interface Props {
  leadId: string;
  position: PoolPosition;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}

export function DepositTransferSection({ leadId, position, open, onOpenChange, onChanged }: Props) {
  const [rows, setRows] = useState<TransferRow[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    return fetch(`/api/leads/${leadId}/deposit-transfers`)
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((j) => setRows(j.data ?? []))
      .catch(() => setRows([]));
  }, [leadId]);

  useEffect(() => { load(); }, [load]);

  const decide = async (row: TransferRow, action: "approve" | "reject") => {
    let reason: string | undefined;
    if (action === "approve") {
      const [from, to] = row.direction === "out" ? ["this customer", row.other_name] : [row.other_name, "this customer"];
      if (!window.confirm(`Move ${formatCurrency(row.amount)} of security deposit from ${from} to ${to}?`)) return;
    } else {
      reason = window.prompt("Why is this transfer being rejected?")?.trim();
      if (!reason) return;
    }
    setBusyId(row.id);
    const res = await fetch(`/api/deposit-transfers/${row.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, reason }),
    });
    const json = await res.json().catch(() => null);
    setBusyId(null);
    if (!res.ok) {
      toast.error(json?.error || "Could not update the transfer");
      return;
    }
    toast.success(action === "approve" ? "Deposit transferred" : "Transfer rejected");
    await load();
    onChanged();
  };

  return (
    <>
      {rows.length > 0 && (
        <div className="border-t pt-2 space-y-2">
          <p className="text-[11px] font-semibold">Deposit transfers</p>
          {rows.map((t) => (
            <div key={t.id} className="text-[11px] space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span>
                  <strong className="tabular-nums">{formatCurrency(t.amount)}</strong>{" "}
                  {t.direction === "out" ? "to" : "from"}{" "}
                  <Link href={`/leads/${t.other_lead_id}?tab=activities#security-deposit`} className="underline">{t.other_name}</Link>
                </span>
                <Badge variant="outline" className={`text-[10px] ${DEPOSIT_TRANSFER_STATUS_COLORS[t.status]}`}>
                  {DEPOSIT_TRANSFER_STATUS_LABELS[t.status]}
                </Badge>
              </div>
              <p className="text-muted-foreground">
                {t.reason} · requested by {t.requested_by_name ?? "—"} on {formatDate(t.requested_at)}
                {t.approved_by_name && <> · approved by {t.approved_by_name}</>}
                {t.rejection_reason && <> · rejected: {t.rejection_reason}</>}
                {t.proof_path && (
                  <> · <a href={t.proof_path} target="_blank" rel="noreferrer" className="underline">file</a></>
                )}
              </p>
              {(t.can_approve || t.can_reject) && (
                <div className="flex gap-2 pt-1">
                  {t.can_approve && (
                    <Button size="sm" className="h-6 text-[11px]" disabled={busyId === t.id} onClick={() => decide(t, "approve")}>
                      Approve
                    </Button>
                  )}
                  {t.can_reject && (
                    <Button size="sm" variant="outline" className="h-6 text-[11px]" disabled={busyId === t.id} onClick={() => decide(t, "reject")}>
                      Reject
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {open && (
        <TransferDialog
          leadId={leadId}
          position={position}
          onClose={() => onOpenChange(false)}
          onRequested={async () => { onOpenChange(false); await load(); onChanged(); }}
        />
      )}
    </>
  );
}

interface LeadOption { id: string; first_name: string | null; last_name: string | null; company: string | null }
const leadLabel = (l: LeadOption) => {
  const person = `${l.first_name ?? ""} ${l.last_name ?? ""}`.trim();
  return l.company ? `${l.company}${person ? ` (${person})` : ""}` : person || "Customer";
};

function TransferDialog({ leadId, position, onClose, onRequested }: {
  leadId: string;
  position: PoolPosition;
  onClose: () => void;
  onRequested: () => void;
}) {
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<LeadOption[]>([]);
  const [to, setTo] = useState<LeadOption | null>(null);
  const [toPosition, setToPosition] = useState<(PoolPosition & { contracts: number }) | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (to || search.trim().length < 2) { setOptions([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/leads?search=${encodeURIComponent(search.trim())}&limit=8`, { signal: controller.signal })
        .then((r) => r.json())
        .then((j) => setOptions(((j.data ?? []) as LeadOption[]).filter((l) => l.id !== leadId)))
        .catch(() => {});
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, to, leadId]);

  useEffect(() => {
    setToPosition(null);
    if (!to) return;
    let current = true;
    fetch(`/api/leads/${to.id}/deposit-summary`)
      .then((r) => r.json())
      .then((j) => {
        if (current && j.data) {
          setToPosition({ required: Number(j.data.total_required), available: Number(j.data.available), contracts: j.data.contracts.length });
        }
      })
      .catch(() => {});
    return () => { current = false; };
  }, [to]);

  const value = Number(amount) || 0;
  const tooMuch = value > position.available + 0.01;
  const noContract = toPosition?.contracts === 0;
  const preview = toPosition && value > 0 && !tooMuch ? previewTransfer(position, toPosition, value) : null;
  const ready = !!to && !!toPosition && !noContract && value > 0 && !tooMuch && reason.trim().length >= 3;

  const submit = async () => {
    if (!ready || !to) return;
    setSaving(true);
    const form = new FormData();
    form.set("to_lead_id", to.id);
    form.set("amount", String(value));
    form.set("reason", reason.trim());
    if (proof) form.set("proof", proof);
    const res = await fetch(`/api/leads/${leadId}/deposit-transfers`, { method: "POST", body: form });
    const json = await res.json().catch(() => null);
    setSaving(false);
    if (!res.ok) {
      toast.error(json?.error || "Could not request the transfer");
      return;
    }
    toast.success("Sent to an admin for approval");
    onRequested();
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Transfer security deposit</DialogTitle>
          <DialogDescription>
            Move money held for this customer to another. An admin other than you has to approve it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="transfer-to">Receiving customer</Label>
            {to ? (
              <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                <span>{leadLabel(to)}</span>
                <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => { setTo(null); setSearch(""); }}>Change</Button>
              </div>
            ) : (
              <>
                <Input id="transfer-to" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by company or name" />
                {options.length > 0 && (
                  <div className="rounded-md border divide-y">
                    {options.map((l) => (
                      <button key={l.id} type="button" className="block w-full px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setTo(l)}>
                        {leadLabel(l)}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            {noContract && <p className="text-xs text-red-600">This customer has no contract yet. Create its contract first.</p>}
          </div>

          <div className="space-y-1">
            <Label htmlFor="transfer-amount">Amount (up to {formatCurrency(position.available)})</Label>
            <Input id="transfer-amount" type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            {tooMuch && <p className="text-xs text-red-600">More than the deposit available.</p>}
          </div>

          {preview && (
            <div className="rounded-md border bg-slate-50 px-3 py-2 text-xs space-y-1">
              {([["This customer", preview.from], ["Receiving customer", preview.to]] as const).map(([label, p]) => (
                <div key={label} className="flex justify-between gap-3">
                  <span>{label} will hold {formatCurrency(p.available)}</span>
                  <span className={p.shortfall > 0 ? "text-amber-700 font-medium" : "text-emerald-700"}>
                    {p.shortfall > 0 ? `short by ${formatCurrency(p.shortfall)}` : "fully covered"}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="transfer-reason">Reason</Label>
            <Textarea id="transfer-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>

          <div className="space-y-1">
            <Label htmlFor="transfer-proof">Customer&apos;s letter or email (optional)</Label>
            <Input id="transfer-proof" type="file" accept="image/*,application/pdf" onChange={(e) => setProof(e.target.files?.[0] ?? null)} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready || saving} onClick={submit}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Send for approval
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

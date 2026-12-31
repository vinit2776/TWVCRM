"use client";

import { useEffect, useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AttachmentDialog } from "@/components/petty-cash/attachments";
import { useFetch } from "@/hooks/use-fetch";
import {
  PC_LINE_KIND_LABELS, PC_LINE_STATUS_LABELS, PC_NO_BILL_FLAG_AMOUNT, PC_SLIP_METHOD_LABELS,
  amountOwed, canEditLines, canHandleCash, slipFigures, type PcLineKind, type PcSlip, type PcSlipLine,
} from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";

export interface SlipViewer { id: string; role: string; full_name: string }
export interface SlipPerson { id: string; full_name: string; phone: string | null; role: string }
export interface SlipsResponse {
  enabled: boolean;
  viewer: SlipViewer;
  today: string;
  dueDays: number;
  slips: PcSlip[];
  budget?: { limit: number; used: number };
  people?: SlipPerson[];
  approvalAbove?: number;
}

/** Fetch again when `version` changes: something else on the page changed the data. */
/** Sends a just-added line to Accounts. False when it stays unsent, so the person can press Submit. */
export async function sendLine(slipId: string, lineId: string, received: boolean) {
  try {
    await send(`/api/petty-cash/slips/${slipId}/send`, "POST", { line_id: lineId, received });
    return true;
  } catch {
    return false;
  }
}

export function useRefetchOn(version: unknown, refetch: () => void) {
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    refetch();
  }, [version, refetch]);
}

export function useSlips(scope: "mine" | "all") {
  return useFetch<SlipsResponse | null>("/api/petty-cash/slips", {
    params: { scope },
    initialData: null,
    // The route returns the payload itself, not {data: …}.
    select: (json) => json as unknown as SlipsResponse,
  });
}

/** JSON call that throws the server's own message, so toasts say what actually went wrong. */
export async function send<T = unknown>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "Something went wrong. Try again.");
  return json as T;
}

const KIND_TONE: Record<PcLineKind, string> = {
  bill: "bg-green-100 text-green-800",
  payment_proof: "bg-blue-100 text-blue-800",
  no_bill: "bg-amber-100 text-amber-800",
  return: "bg-gray-100 text-gray-700",
};

// Same colours as the slip's own chips: orange = yours to submit, blue = sent to Accounts.
const LINE_STATUS_TONE: Record<PcSlipLine["status"], string> = {
  draft: "bg-orange-100 text-orange-800",
  sent: "bg-blue-100 text-blue-800",
  accepted: "bg-green-100 text-green-800",
  sent_back: "bg-red-100 text-red-800",
};

const LINE_ROW_TONE: Record<PcSlipLine["status"], string> = {
  draft: "bg-orange-50 border-l-orange-500",
  sent: "bg-blue-50 border-l-blue-500",
  accepted: "bg-green-50 border-l-green-600",
  sent_back: "bg-red-50 border-l-red-500",
};

export function SlipStatusChips({ slip, today }: { slip: PcSlip; today: string }) {
  const f = slipFigures(slip, today);
  const chip = (text: string, tone: string) => <Badge variant="secondary" className={`text-xs ${tone}`}>{text}</Badge>;
  if (slip.status === "waiting_admin") return chip("Waiting for admin", "bg-amber-100 text-amber-800");
  if (slip.status === "ready") return chip("Approved · hand over", "bg-blue-100 text-blue-800");
  if (slip.status === "rejected") return chip("Rejected by admin", "bg-red-100 text-red-800");
  if (slip.status === "cancelled") return chip("Cancelled", "bg-gray-100 text-gray-600");
  if (slip.status === "cleared") return chip("Cleared", "bg-green-100 text-green-800");
  if (slip.status === "to_repay") return chip(`We owe ${formatCurrency(amountOwed(slip))}`, "bg-blue-100 text-blue-800");
  if (slip.kind === "claim" && f.sent === 0 && f.draft === 0) return chip("Claim pending to send", "bg-gray-100 text-gray-700");
  return (
    <span className="inline-flex flex-wrap gap-1">
      {f.draft > 0 && chip(`Not sent ${formatCurrency(f.draft)}`, "bg-orange-100 text-orange-800")}
      {f.overdue
        ? chip(`Overdue: ${formatCurrency(f.toSend)}`, "bg-red-100 text-red-800")
        : f.toSend > 0 && chip("Waiting on staff", "bg-amber-100 text-amber-800")}
      {f.sent > 0 && chip(`Not approved yet ${formatCurrency(f.sent)}`, "bg-blue-100 text-blue-800")}
    </span>
  );
}

export function SlipProgress({ slip, today, you }: { slip: PcSlip; today: string; you?: boolean }) {
  const f = slipFigures(slip, today);
  const pct = (v: number) => `${Math.min(100, (v / slip.amount) * 100)}%`;
  if (slip.kind === "claim") {
    return (
      <p className="text-xs text-muted-foreground">
        {you ? "You paid this from your own money" : "Paid from their own money"}
        {f.accepted > 0 && ` · accepted ${formatCurrency(f.accepted)}`}
        {f.sent > 0 && ` · sent to Accounts ${formatCurrency(f.sent)}`}
        {f.draft > 0 && ` · pending to send ${formatCurrency(f.draft)}`}
      </p>
    );
  }
  return (
    <div className="space-y-1">
      <div className="h-2 rounded-full bg-muted overflow-hidden flex">
        <div className="bg-green-600" style={{ width: pct(f.accepted) }} />
        <div className="bg-blue-500" style={{ width: pct(Math.min(f.sent, slip.amount - f.accepted)) }} />
      </div>
      <p className="text-xs text-muted-foreground">
        Given {formatCurrency(slip.amount)}
        {f.accepted > 0 && ` · accepted ${formatCurrency(f.accepted)}`}
        {f.sent > 0 && ` · sent to Accounts ${formatCurrency(f.sent)}`}
        {f.draft > 0 && ` · pending to send ${formatCurrency(f.draft)}`}
        {" · "}
        <strong className="text-foreground">
          {f.toSend > 0 ? `${you ? "you still need to submit bills for" : "staff still to submit"} ${formatCurrency(f.toSend)}` : "nothing more to submit"}
        </strong>
      </p>
    </div>
  );
}

export function slipSubtitle(slip: PcSlip): string {
  if (slip.kind === "claim") return `${slip.slip_number} · claim for money paid from own pocket`;
  if (!slip.given_at) return `${slip.slip_number} · raised by ${slip.created_by_name ?? "Accounts"} · not handed over yet`;
  const how = slip.method === "cash" ? "in cash" : `by ${PC_SLIP_METHOD_LABELS[slip.method]}, ref ${slip.reference}`;
  return `${slip.slip_number} · given ${formatDate(slip.given_at)} by ${slip.given_by_name ?? "Accounts"} ${how} · submit bills by ${formatDate(slip.due_date)}`;
}

/** A rejected line stays as it is; this copies it, bill included, into a new unsent one. */
export function UseAgain({ slip, line, viewer, onChanged }: { slip: PcSlip; line: PcSlipLine; viewer: SlipViewer; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (line.status !== "sent_back" || (slip.person_id !== viewer.id && !canHandleCash(viewer.role))) return null;
  if (line.reused) return <p className="text-xs text-muted-foreground">Already used again.</p>;
  return (
    <Button size="sm" variant="outline" className="mt-1 h-7 text-xs" disabled={busy}
      onClick={async () => {
        setBusy(true);
        const { toast } = await import("sonner");
        try {
          await send(`/api/petty-cash/slips/${slip.id}/lines/${line.id}/reuse`, "POST");
          toast.success("Copied as a new entry. Change nothing or add what was missing, then send it.");
          onChanged();
        } catch (e) { toast.error(e instanceof Error ? e.message : "Could not use it again"); }
        finally { setBusy(false); }
      }}>
      {line.attachment_count > 0 ? "Use again (keeps the bill)" : "Use again"}
    </Button>
  );
}

/** The lines on a slip, each with its proof and, when allowed, Remove. */
export function SlipLines({
  slip, viewer, onChanged,
}: { slip: PcSlip; viewer: SlipViewer; onChanged: () => void }) {
  const [proofOf, setProofOf] = useState<PcSlipLine | null>(null);
  const editable = canEditLines(viewer.role, viewer.id, slip).ok;
  const open = (l: PcSlipLine) => editable && l.status === "draft";

  const remove = async (l: PcSlipLine) => {
    if (!window.confirm(`Remove "${l.description}" (${formatCurrency(l.amount)})?`)) return;
    try {
      await send(`/api/petty-cash/slips/${slip.id}/lines/${l.id}`, "DELETE");
      onChanged();
    } catch (e) {
      const { toast } = await import("sonner");
      toast.error(e instanceof Error ? e.message : "Could not remove");
    }
  };

  if (!slip.lines.length) return <p className="text-sm text-muted-foreground">Nothing added yet.</p>;
  return (
    <ul className="space-y-2">
      {slip.lines.map((l) => (
        <li key={l.id} className={`flex flex-wrap items-start justify-between gap-2 rounded-md border-l-4 px-3 py-2 text-sm ${LINE_ROW_TONE[l.status]}`}>
          <div className="min-w-0">
            <div>
              {l.description} <Badge variant="secondary" className={`text-xs ${KIND_TONE[l.kind]}`}>{PC_LINE_KIND_LABELS[l.kind]}</Badge>
            </div>
            {l.no_bill_reason && <p className="text-xs text-muted-foreground">Why no bill: {l.no_bill_reason}</p>}
            {l.reference && <p className="text-xs text-muted-foreground">Transfer ref {l.reference}</p>}
            {l.added_by_name && <p className="text-xs text-amber-700">Added by {l.added_by_name} on their behalf</p>}
            {l.head_name && <p className="text-xs text-muted-foreground">Head: {l.head_name}{l.voucher_no ? ` · Tally ${l.voucher_no}` : ""}</p>}
            {l.kind === "no_bill" && l.amount > PC_NO_BILL_FLAG_AMOUNT && (
              <p className="text-xs text-amber-700">Above {formatCurrency(PC_NO_BILL_FLAG_AMOUNT)} with no bill. Accounts will look closely.</p>
            )}
            {(l.kind === "bill" || l.kind === "payment_proof") && l.attachment_count === 0 && (
              <p className="text-xs text-amber-700">No photo attached. Press &quot;Add photo&quot; to attach it.</p>
            )}
            {l.status === "sent_back" && (
              <p className="text-xs text-red-600">Rejected because: {l.review_note ?? "no reason recorded"}</p>
            )}
            <UseAgain slip={slip} line={l} viewer={viewer} onChanged={onChanged} />
            {(l.kind === "bill" || l.kind === "payment_proof") && (
              <Button size="sm" variant="ghost" className="h-7 px-1 text-xs" onClick={() => setProofOf(l)}>
                <Paperclip className="h-3 w-3 mr-1" />
                {l.attachment_count > 0 ? `View (${l.attachment_count})` : "Add photo"}
              </Button>
            )}
          </div>
          <div className="text-right">
            <p className="font-semibold">{formatCurrency(l.amount)}</p>
            <Badge variant="secondary" className={`text-xs ${LINE_STATUS_TONE[l.status]}`}>{PC_LINE_STATUS_LABELS[l.status]}</Badge>
            {open(l) && (
              <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => remove(l)}>Remove</button>
            )}
          </div>
        </li>
      ))}
      {proofOf && (
        <AttachmentDialog
          open
          onOpenChange={(o) => { if (!o) { setProofOf(null); onChanged(); } }}
          title={proofOf.description}
          description="The bill, or a screenshot of the payment."
          target={{ slipLineId: proofOf.id }}
          canAdd={open(proofOf)}
          canRemove={() => open(proofOf)}
          addLabel="Add a photo or PDF"
          emptyText="Nothing is attached to this line."
        />
      )}
    </ul>
  );
}

/** For a line approved without its Tally voucher number: says so, and takes it there. */
export function VoucherFill({ lineId, onChanged, compact }: { lineId: string; onChanged: () => void; compact?: boolean }) {
  const [voucher, setVoucher] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await send("/api/petty-cash/slips/post", "POST", { line_ids: [lineId], voucher_no: voucher.trim() });
      toast.success("Voucher number saved.");
      onChanged();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not save it"); }
    finally { setBusy(false); }
  };
  return (
    <div className="space-y-1">
      {!compact && <p className="text-xs text-amber-700">Voucher number missing. Enter it in Tally, then save the number here.</p>}
      <div className="flex gap-2">
        <Input className={compact ? "h-8 w-28" : "h-8 w-44"} value={voucher} onChange={(e) => setVoucher(e.target.value)} placeholder={compact ? "Missing" : "Tally voucher no"} aria-label="Tally voucher number" />
        <Button size="sm" disabled={busy || !voucher.trim()} onClick={save}>Save</Button>
      </div>
    </div>
  );
}

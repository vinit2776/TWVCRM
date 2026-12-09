"use client";

/**
 * LeadDepositSummary — consolidated security-deposit picture for a
 * customer, pooled across every contract they hold (not just one
 * deposit_carried_from renewal chain — see 00502_pooled_customer_deposits.sql).
 *
 * Sits next to LeadBillingSnippet on the lead profile: that answers "how
 * much has this customer paid us", this answers "how much deposit do we
 * hold against them, across all their contracts, and is any of it still
 * owed."
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ShieldCheck, Loader2 } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/utils";
import { CONTRACT_STATUS_LABELS } from "@/lib/constants";
import { toast } from "sonner";
import { DepositCollectDialog } from "@/components/contracts/deposit-collect-dialog";
import { MoveDepositDialog } from "@/components/leads/move-deposit-dialog";

interface ContractBreakdownRow {
  contract_id: string;
  contract_number: string;
  status: string;
  required: number;
  collected: number;
  refunded: number;
  shortfall: number;
  is_renewal_child: boolean;
  is_superseded: boolean;
  start_date: string | null;
  end_date: string | null;
  tenure_months: number | null;
}

interface DepositSummary {
  lead_id: string;
  total_required: number;
  deposit_collected: number;
  committed: number;
  available: number;
  /** Received on a proposal, not yet recorded on a contract. */
  on_proposal: number;
  collect_on_proposal: { proposal_id: string; proposal_number: string } | null;
  total_shortfall: number;
  unavailable_reason: string | null;
  contracts: ContractBreakdownRow[];
  breakdown: { unallocated: number };
  transfers?: { id: string; direction: "in" | "out"; other_name: string; amount: number; pending: boolean; standalone?: boolean }[];
}

interface Props {
  leadId: string;
  currentUserRole?: string;
}

const TILE_COLUMNS: Record<number, string> = { 3: "grid-cols-3", 4: "grid-cols-4", 5: "grid-cols-5" };

export function LeadDepositSummary({ leadId, currentUserRole }: Props) {
  const [data, setData] = useState<DepositSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [collectFor, setCollectFor] = useState<{ contractId: string; shortfall: number } | null>(null);

  const canCollect = ["admin", "manager", "accounts"].includes(currentUserRole ?? "");
  const canMove = ["admin", "manager", "sales_rep"].includes(currentUserRole ?? "");
  const [moveOpen, setMoveOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const decide = async (id: string, kind: "approve" | "reject") => {
    let body: string | undefined;
    if (kind === "reject") {
      const reason = window.prompt("Why is this move being cancelled?");
      if (!reason?.trim()) return;
      body = JSON.stringify({ reason: reason.trim() });
    } else if (!window.confirm("Approve moving this deposit to the other customer? It can't be undone here.")) return;
    setBusyId(id);
    const res = await fetch(`/api/deposit-transfers/${id}/${kind}`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    setBusyId(null);
    if (res.ok) { toast.success(kind === "approve" ? "Approved" : "Cancelled"); load(); }
    else { const err = await res.json().catch(() => null); toast.error(err?.error || "Couldn't save"); }
  };

  const load = useCallback(() => {
    setLoading(true);
    return fetch(`/api/leads/${leadId}/deposit-summary`)
      .then((r) => r.json())
      .then((j) => setData(j.data))
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [leadId]);

  useEffect(() => { load(); }, [load]);

  if (loading) {
    return (
      <Card id="security-deposit">
        <CardContent className="p-4">
          <div className="text-xs text-muted-foreground py-6 text-center flex items-center justify-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading…
          </div>
        </CardContent>
      </Card>
    );
  }

  // No contracts at all for this lead — nothing to show.
  if (!data || data.contracts.length === 0) return null;

  const multiContract = data.contracts.length > 1;
  // The deposit is one pool, so there is one balance to collect; it is recorded against the contract carrying the shortfall.
  const collectTarget = data.contracts.find((c) => c.shortfall > 0);

  return (
    <Card id="security-deposit">
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <h3 className="text-sm font-semibold">
            Security deposit{multiContract ? " (consolidated across all contracts)" : ""}
          </h3>
          {data.collect_on_proposal ? (
            <Button asChild size="sm" variant="outline" className="ml-auto h-7 text-xs">
              <Link href={`/proposals/${data.collect_on_proposal.proposal_id}`}>
                Collect on {data.collect_on_proposal.proposal_number}
              </Link>
            </Button>
          ) : collectTarget && canCollect && (
            <Button
              size="sm"
              className="ml-auto h-7 text-xs"
              onClick={() => setCollectFor({ contractId: collectTarget.contract_id, shortfall: data.total_shortfall })}
            >
              Collect balance
            </Button>
          )}
        </div>

        <div className={`grid gap-2 ${TILE_COLUMNS[3 + Number(data.on_proposal > 0) + Number(data.breakdown?.unallocated > 0)]}`}>
          <Tile label="Required" value={formatCurrency(data.total_required)} tone="slate" />
          <Tile label="Available" value={formatCurrency(data.available)} tone="emerald" />
          {data.on_proposal > 0 && (
            <Tile label="Received on proposal" value={formatCurrency(data.on_proposal)} tone="emerald" />
          )}
          <Tile
            label="Shortfall"
            value={formatCurrency(data.total_shortfall)}
            tone={data.total_shortfall > 0 ? "amber" : "blue"}
          />
          {data.breakdown?.unallocated > 0 && (
            <Tile label="Unallocated" value={formatCurrency(data.breakdown.unallocated)} tone="blue" />
          )}
        </div>

        {multiContract && (
          <div className="border-t pt-2 space-y-1">
            {data.contracts.map((c) => (
              <div key={c.contract_id} className="space-y-0.5">
                <div className="flex items-center justify-between text-[11px] gap-2">
                  <span className="text-muted-foreground">
                    {c.contract_number}
                    {c.is_renewal_child && <span className="ml-1 text-[10px]">(renewal, carries forward)</span>}
                    {c.is_superseded && <span className="ml-1 text-[10px]">(superseded by renewal — see below)</span>}
                    <span className="ml-1 text-[10px]">
                      · {CONTRACT_STATUS_LABELS[c.status as keyof typeof CONTRACT_STATUS_LABELS] || c.status}
                    </span>
                  </span>
                  <span className="tabular-nums flex items-center gap-2 shrink-0">
                    <span>
                      {c.is_superseded || c.status === "terminated"
                        ? "—"
                        : c.required > 0 ? `required ${formatCurrency(c.required)}` : "—"}
                      {c.collected > 0 && <> · collected <strong className="text-foreground">{formatCurrency(c.collected)}</strong></>}
                      {c.refunded > 0 && <> · refunded {formatCurrency(c.refunded)}</>}
                      {c.shortfall > 0 && <> · <span className="text-amber-700">shortfall {formatCurrency(c.shortfall)}</span></>}
                    </span>
                  </span>
                </div>
                {c.start_date && c.end_date && (
                  <div className="text-[10px] text-muted-foreground/70">
                    {formatDate(c.start_date)} → {formatDate(c.end_date)}
                    {c.tenure_months ? ` (${c.tenure_months} mo)` : ""}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {!!data.transfers?.length && (
          <div className="border-t pt-2 space-y-0.5">
            {data.transfers.map((t) => (
              <p key={t.id} className="text-[11px] text-muted-foreground">
                <strong className="text-foreground tabular-nums">{formatCurrency(t.amount)}</strong>{" "}
                {t.direction === "out" ? "moved to" : "received from"} {t.other_name}{t.standalone ? "" : " at contract exit"}
                {t.pending && <span className="text-amber-700"> · awaiting approval</span>}
                {t.pending && t.standalone && t.direction === "out" && canMove && (
                  <span className="ml-2 inline-flex gap-1">
                    {currentUserRole === "admin" && (
                      <Button size="sm" variant="outline" className="h-5 px-2 text-[10px]" disabled={busyId === t.id} onClick={() => decide(t.id, "approve")}>Approve</Button>
                    )}
                    <Button size="sm" variant="ghost" className="h-5 px-2 text-[10px]" disabled={busyId === t.id} onClick={() => decide(t.id, "reject")}>Cancel</Button>
                  </span>
                )}
              </p>
            ))}
          </div>
        )}
      </CardContent>

      {canMove && data.breakdown.unallocated > 0 && (
        <div className="border-t px-4 py-2 text-[11px] text-muted-foreground flex items-center justify-between gap-2">
          <span>{formatCurrency(data.breakdown.unallocated)} is free: no contract of this customer needs it.</span>
          <Button size="sm" variant="outline" className="h-6 text-[11px]" onClick={() => setMoveOpen(true)}>Move to another customer</Button>
        </div>
      )}

      {moveOpen && (
        <MoveDepositDialog
          leadId={leadId}
          free={data.breakdown.unallocated}
          open={moveOpen}
          onOpenChange={setMoveOpen}
          onDone={load}
        />
      )}

      {collectFor && (
        <DepositCollectDialog
          contractId={collectFor.contractId}
          open={!!collectFor}
          onOpenChange={(open) => { if (!open) setCollectFor(null); }}
          prefillShortfall={collectFor.shortfall}
          onCollected={() => { setCollectFor(null); load(); }}
        />
      )}
    </Card>
  );
}

function Tile({ label, value, tone }: { label: string; value: string; tone: "emerald" | "blue" | "slate" | "amber" }) {
  const tones = {
    emerald: "bg-emerald-50 text-emerald-900 border-emerald-200",
    blue:    "bg-blue-50    text-blue-900    border-blue-200",
    slate:   "bg-slate-50   text-slate-900   border-slate-200",
    amber:   "bg-amber-50   text-amber-900   border-amber-200",
  };
  return (
    <div className={`rounded-md border px-3 py-2 ${tones[tone]}`}>
      <div className="text-[10px] uppercase tracking-wide opacity-70">{label}</div>
      <div className="text-base font-bold mt-0.5 tabular-nums">{value}</div>
    </div>
  );
}

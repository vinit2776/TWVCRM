"use client";

import { useEffect, useState, useCallback, useMemo, Suspense } from "react";
import { useCurrentUser } from "@/providers/current-user-provider";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ClipboardCheck, CheckCircle2, XCircle, Clock, Loader2,
  Gift, RefreshCw, Percent,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { emitApprovalChanged, onApprovalChanged } from "@/lib/approval-events";
import { formatCurrency, apiErrorMessage } from "@/lib/utils";
import { useWaitingForMe } from "@/hooks/use-waiting-for-me";
import { ApprovalInbox } from "@/components/approvals/approval-inbox";
import { ApprovalCard } from "@/components/approvals/approval-card";
import { CleanUpOldDialog } from "@/components/approvals/clean-up-old-dialog";
import { OnHoldSection } from "@/components/approvals/on-hold-section";
import { ExpiryProvider } from "@/components/approvals/expiry-parts";
import { MyRequests, useMyRequests } from "@/components/approvals/my-requests";
import { APPROVAL_LINK_PARAM, findLinked } from "@/lib/approval-link";
import {
  LARGE_AMOUNT,
  PRIORITY_HINTS,
  PRIORITY_LABELS,
  priorityOf,
  type ApprovalPriority,
  type WaitingItem,
} from "@/lib/waiting-for-me-types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ApprovalRequest {
  id: string;
  approval_type: string;
  entity_type: string;
  entity_id: string;
  entity_reference: string | null;
  requested_by: string;
  requested_at: string;
  created_at: string;
  reason: string | null;
  metadata: Record<string, unknown>;
  status: string;
  acted_by: string | null;
  acted_at: string | null;
  rejection_reason: string | null;
  expires_at: string | null;
  requester?: { id: string; full_name: string; email: string; role: string } | null;
  actor?: { id: string; full_name: string } | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function timeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function timeLeft(iso: string): string {
  const diff = Math.floor((new Date(iso).getTime() - Date.now()) / 1000);
  if (diff <= 0) return "Expired";
  if (diff < 3600) return `${Math.floor(diff / 60)}m left`;
  return `${Math.floor(diff / 3600)}h left`;
}

function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case "approved": return <Badge className="text-xs bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border border-emerald-200">Approved</Badge>;
    case "rejected": return <Badge className="text-xs bg-red-100 text-red-700 hover:bg-red-100 border border-red-200">Rejected</Badge>;
    case "expired":  return <Badge className="text-xs bg-slate-100 text-slate-600 hover:bg-slate-100 border border-slate-200">Expired</Badge>;
    default:         return <Badge className="text-xs bg-amber-100 text-amber-700 hover:bg-amber-100 border border-amber-200">Pending</Badge>;
  }
}

const TYPE_LABELS: Record<string, string> = {
  comp_request:         "Comp Request",
  escalation_reduction: "Escalation Reduction",
  escalation_waiver:    "Escalation Waiver",
  unifi_adhoc_voucher:  "WiFi Voucher",
  voucher_replacement:  "Voucher Replacement",
};

const ESCALATION_APPROVAL_TYPES = ["escalation_reduction", "escalation_waiver"];

// ---------------------------------------------------------------------------
// Row component
// ---------------------------------------------------------------------------

function CompRequestRow({
  req,
  canAct,
  onActed,
}: {
  req: ApprovalRequest;
  canAct: boolean;
  onActed: () => void;
}) {
  const meta = req.metadata || {};
  const [acting, setActing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");

  const bookingRef = String(meta.booking_number ?? req.entity_reference ?? req.entity_id);

  const handleAction = async (action: "approve" | "reject") => {
    if (action === "reject" && !rejectionReason.trim()) {
      toast.error("Please provide a rejection reason");
      return;
    }
    setActing(true);
    try {
      const res = await fetch(`/api/approval-requests/${req.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "reject" ? { rejection_reason: rejectionReason.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(apiErrorMessage(json.error, `Failed to ${action}`));
        return;
      }
      toast.success(json.message || `Request ${action}d`);
      emitApprovalChanged();
      onActed();
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="border border-border rounded-lg p-4 space-y-3 hover:bg-muted/10 transition-colors">
      {/* Header row */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <Gift className="h-4 w-4 text-emerald-600 shrink-0" />
          <div>
            <div className="flex items-center gap-2">
              <Badge className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-800 hover:bg-emerald-100">
                {TYPE_LABELS[req.approval_type] || req.approval_type}
              </Badge>
              <StatusBadge status={req.status} />
            </div>
            <p className="text-sm font-medium mt-0.5">
              <Link href={`/bookings/${bookingRef}`} className="hover:underline text-primary font-mono">
                {bookingRef}
              </Link>
              {meta.space_name ? <span className="text-muted-foreground font-normal"> — {String(meta.space_name)}</span> : null}
            </p>
          </div>
        </div>
        <span className="text-xs text-muted-foreground shrink-0">{timeAgo(req.requested_at || req.created_at)}</span>
      </div>

      {/* Details */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <div>
          <span className="font-medium text-foreground">Requested by: </span>
          {(req.requester as { full_name?: string } | null)?.full_name || "Unknown"}
        </div>
        {meta.total_amount_with_gst != null && Number(meta.total_amount_with_gst) > 0 && (
          <div>
            <span className="font-medium text-foreground">Total to waive: </span>
            ₹{Number(meta.total_amount_with_gst).toLocaleString("en-IN")}
          </div>
        )}
        {meta.reason_label != null && (
          <div>
            <span className="font-medium text-foreground">Reason: </span>
            {String(meta.reason_label)}
          </div>
        )}
        {req.expires_at && req.status === "pending" && (
          <div className="flex items-center gap-1">
            <Clock className="h-3 w-3" />
            <span className={new Date(req.expires_at) < new Date() ? "text-red-600" : ""}>
              {timeLeft(req.expires_at)}
            </span>
          </div>
        )}
      </div>

      {meta.details != null && (
        <p className="text-xs text-muted-foreground italic border-l-2 border-border pl-2">
          &ldquo;{String(meta.details)}&rdquo;
        </p>
      )}

      {/* Resolved state */}
      {req.status === "rejected" && req.rejection_reason && (
        <p className="text-xs bg-red-50 border border-red-200 rounded px-2 py-1.5 text-red-700">
          <strong>Rejection reason:</strong> {req.rejection_reason}
        </p>
      )}
      {req.status !== "pending" && req.actor && (
        <p className="text-xs text-muted-foreground">
          {req.status === "approved" ? "Approved" : req.status === "rejected" ? "Rejected" : "Handled"} by{" "}
          {(req.actor as { full_name?: string }).full_name || "Unknown"}
          {req.acted_at ? ` · ${timeAgo(req.acted_at)}` : ""}
        </p>
      )}

      {/* Action buttons (pending only, for authorised roles) */}
      {req.status === "pending" && canAct && (
        <div className="space-y-2 pt-1">
          {rejecting && (
            <Input
              autoFocus
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="Reason for rejection (required)…"
              className="h-8 text-xs"
            />
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              className="flex-1 h-8 text-xs bg-emerald-600 hover:bg-emerald-700"
              disabled={acting}
              onClick={() => handleAction("approve")}
            >
              {acting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <CheckCircle2 className="h-3 w-3 mr-1" />}
              Approve Comp
            </Button>
            {rejecting ? (
              <Button
                size="sm" variant="destructive" className="flex-1 h-8 text-xs"
                disabled={acting || !rejectionReason.trim()}
                onClick={() => handleAction("reject")}
              >
                {acting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <XCircle className="h-3 w-3 mr-1" />}
                Confirm Reject
              </Button>
            ) : (
              <Button
                size="sm" variant="outline" className="flex-1 h-8 text-xs text-destructive hover:text-destructive"
                onClick={() => { setRejecting(true); setRejectionReason(""); }}
              >
                <XCircle className="h-3 w-3 mr-1" />Reject
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Escalation approval row (negotiated escalation reduction/waiver on a
// contract renewal — blocks activation until acted on)
// ---------------------------------------------------------------------------

function EscalationApprovalRow({
  req,
  canAct,
  onActed,
}: {
  req: ApprovalRequest;
  canAct: boolean;
  onActed: () => void;
}) {
  const meta = req.metadata || {};
  const [acting, setActing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");

  const handleAction = async (action: "approve" | "reject") => {
    if (action === "reject" && !rejectionReason.trim()) {
      toast.error("Please provide a rejection reason");
      return;
    }
    setActing(true);
    try {
      const res = await fetch(`/api/approval-requests/${req.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "reject" ? { rejection_reason: rejectionReason.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(apiErrorMessage(json.error, `Failed to ${action}`));
        return;
      }
      toast.success(json.message || `Request ${action}d`);
      emitApprovalChanged();
      onActed();
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="border border-border rounded-lg p-4 space-y-3 hover:bg-muted/10 transition-colors">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <Percent className="h-4 w-4 text-purple-600 shrink-0" />
          <div>
            <div className="flex items-center gap-2">
              <Badge className="text-[10px] px-1.5 py-0 bg-purple-100 text-purple-800 hover:bg-purple-100">
                {TYPE_LABELS[req.approval_type] || req.approval_type}
              </Badge>
              <StatusBadge status={req.status} />
            </div>
            <p className="text-sm font-medium mt-0.5">
              <Link href={`/contracts/${req.entity_id}`} className="hover:underline text-primary font-mono">
                {req.entity_reference || req.entity_id}
              </Link>
            </p>
          </div>
        </div>
        <span className="text-xs text-muted-foreground shrink-0">{timeAgo(req.requested_at || req.created_at)}</span>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <div>
          <span className="font-medium text-foreground">Requested by: </span>
          {(req.requester as { full_name?: string } | null)?.full_name || "Unknown"}
        </div>
        {meta.parent_contract_number != null && (
          <div>
            <span className="font-medium text-foreground">Renewal of: </span>
            {String(meta.parent_contract_number)}
          </div>
        )}
        {meta.parent_escalation_percentage != null && (
          <div>
            <span className="font-medium text-foreground">Escalation: </span>
            {String(meta.parent_escalation_percentage)}% → <span className="font-semibold text-foreground">{String(meta.proposed_escalation_percentage)}%</span>
          </div>
        )}
        {meta.parent_subtotal != null && meta.proposed_subtotal != null && (
          <div>
            <span className="font-medium text-foreground">Rate: </span>
            {formatCurrency(Number(meta.parent_subtotal))}/mo → <span className="font-semibold text-foreground">{formatCurrency(Number(meta.proposed_subtotal))}/mo</span>
          </div>
        )}
      </div>

      {req.reason && (
        <p className="text-xs text-muted-foreground italic border-l-2 border-border pl-2">
          &ldquo;{req.reason}&rdquo;
        </p>
      )}

      {req.status === "rejected" && req.rejection_reason && (
        <p className="text-xs bg-red-50 border border-red-200 rounded px-2 py-1.5 text-red-700">
          <strong>Rejection reason:</strong> {req.rejection_reason}
        </p>
      )}
      {req.status !== "pending" && req.actor && (
        <p className="text-xs text-muted-foreground">
          {req.status === "approved" ? "Approved" : req.status === "rejected" ? "Rejected" : "Handled"} by{" "}
          {(req.actor as { full_name?: string }).full_name || "Unknown"}
          {req.acted_at ? ` · ${timeAgo(req.acted_at)}` : ""}
        </p>
      )}

      {req.status === "pending" && canAct && (
        <div className="space-y-2 pt-1">
          {rejecting && (
            <Input
              autoFocus
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="Reason for rejection (required)…"
              className="h-8 text-xs"
            />
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              className="flex-1 h-8 text-xs bg-emerald-600 hover:bg-emerald-700"
              disabled={acting}
              onClick={() => handleAction("approve")}
            >
              {acting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <CheckCircle2 className="h-3 w-3 mr-1" />}
              Approve
            </Button>
            {rejecting ? (
              <Button
                size="sm" variant="destructive" className="flex-1 h-8 text-xs"
                disabled={acting || !rejectionReason.trim()}
                onClick={() => handleAction("reject")}
              >
                {acting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <XCircle className="h-3 w-3 mr-1" />}
                Confirm Reject
              </Button>
            ) : (
              <Button
                size="sm" variant="outline" className="flex-1 h-8 text-xs text-destructive hover:text-destructive"
                onClick={() => { setRejecting(true); setRejectionReason(""); }}
              >
                <XCircle className="h-3 w-3 mr-1" />Reject
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

const PRIORITY_ORDER: ApprovalPriority[] = ["urgent", "week", "routine", "old"];

/** Everything waiting for this approver, by priority: desk inbox on wide screens, cards on a phone. */
function WaitingForMe({ linked }: { linked: string | null }) {
  const { expiryEnabled } = useWaitingForMe(true);
  const { user } = useCurrentUser();
  // Pins are open to admins and managers on any item (a sales rep here only sees VO addenda they didn't ask for).
  const canPin = user?.role === "admin" || user?.role === "manager";
  return (
    <ExpiryProvider enabled={expiryEnabled} canPin={canPin}>
      <WaitingList linked={linked} />
    </ExpiryProvider>
  );
}

function WaitingList({ linked }: { linked: string | null }) {
  const { items, loaded, failedKinds, onHold } = useWaitingForMe(true);
  const [kind, setKind] = useState<string>("all");
  const [showOld, setShowOld] = useState(false);
  const [phoneTab, setPhoneTab] = useState<ApprovalPriority>("urgent");
  const [cleanUpOpen, setCleanUpOpen] = useState(false);
  const { user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  // Fixed when the page opens: priorities shift by days, not while you look.
  const [now] = useState(() => Date.now());

  // A shared link: show the request it points at, unfolding its group if needed.
  const linkedItem = findLinked(items, linked);
  const linkedPriority = linkedItem ? priorityOf(linkedItem, now) : null;
  const linkedId = linkedItem?.id ?? null;
  useEffect(() => {
    if (!linkedId || !linkedPriority) return;
    setPhoneTab(linkedPriority);
    if (linkedPriority === "old") setShowOld(true);
    requestAnimationFrame(() => document.getElementById(`card-${linkedId}`)?.scrollIntoView({ block: "start" }));
  }, [linkedId, linkedPriority]);

  const kinds = useMemo(() => {
    const m = new Map<string, number>();
    items.forEach((i) => m.set(i.label, (m.get(i.label) ?? 0) + 1));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [items]);

  const groups = useMemo(() => {
    const shown = kind === "all" ? items : items.filter((i) => i.label === kind);
    const by = new Map<ApprovalPriority, WaitingItem[]>(PRIORITY_ORDER.map((p) => [p, []]));
    shown.forEach((i) => by.get(priorityOf(i, now))!.push(i));
    // Urgent: late-due and largest first. Others: newest first, so the live work is on top.
    by.get("urgent")!.sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0));
    (["week", "routine", "old"] as const).forEach((p) =>
      by.get(p)!.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
    );
    return PRIORITY_ORDER.map((p) => ({ priority: p, items: by.get(p)! })).filter((g) => g.items.length > 0);
  }, [items, kind, now]);

  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin mr-2" />
        <span className="text-sm">Loading…</span>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="space-y-4">
        <Card>
          <CardContent className="py-12 text-center">
            <CheckCircle2 className="h-10 w-10 text-green-400 mx-auto mb-3" />
            <p className="text-sm font-medium">All clear</p>
            <p className="text-xs text-muted-foreground mt-1">Nothing is waiting for you.</p>
          </CardContent>
        </Card>
        <OnHoldSection items={onHold} />
      </div>
    );
  }

  const count = (p: ApprovalPriority) => groups.find((g) => g.priority === p)?.items.length ?? 0;
  const phoneGroup = groups.find((g) => g.priority === phoneTab);
  const oldItems = groups.find((g) => g.priority === "old")?.items ?? [];
  const canCleanUp = isAdmin && oldItems.length > 0;

  return (
    <div className="space-y-4">
      {failedKinds.length > 0 && (
        <p className="text-xs rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
          Some approvals could not be loaded just now, so this list may be short. Try refreshing.
        </p>
      )}

      <div className="grid grid-cols-4 gap-2">
        {PRIORITY_ORDER.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => { setPhoneTab(p); if (p === "old") setShowOld(true); }}
            className={`rounded-lg border bg-card px-3 py-2 text-left transition-colors hover:bg-muted/40 ${phoneTab === p ? "md:ring-0 ring-2 ring-primary" : ""}`}
          >
            <p className={`text-xl font-bold ${p === "urgent" ? "text-red-700" : p === "week" ? "text-amber-700" : p === "old" ? "text-slate-400" : ""}`}>{count(p)}</p>
            <p className="text-[11px] text-muted-foreground leading-tight">{PRIORITY_LABELS[p]}</p>
          </button>
        ))}
      </div>
      <p className="hidden md:block text-xs text-muted-foreground">
        <b className="text-red-700">Urgent</b>: {PRIORITY_HINTS.urgent} (₹{LARGE_AMOUNT.toLocaleString("en-IN")} or more).{" "}
        <b>Over 60 days old</b> are folded away: {PRIORITY_HINTS.old}.
      </p>

      <div className="flex flex-wrap gap-1.5">
        {[["all", items.length] as const, ...kinds].map(([k, n]) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={`rounded-full border px-2.5 py-1 text-xs ${kind === k ? "border-foreground bg-foreground text-background" : "bg-card hover:bg-muted/40"}`}
          >
            {k === "all" ? "All" : k} <b className="ml-0.5">{n}</b>
          </button>
        ))}
      </div>

      {/* Desk: inbox with a detail panel */}
      <div className="hidden md:block">
        <ApprovalInbox
          groups={groups}
          initialId={linkedId}
          showOld={showOld}
          onShowOld={() => setShowOld(true)}
          onCleanUp={canCleanUp ? () => setCleanUpOpen(true) : undefined}
        />
      </div>

      {/* Phone: one priority at a time, as decision cards */}
      <div className="md:hidden space-y-3">
        <p className="text-xs text-muted-foreground">{PRIORITY_LABELS[phoneTab]}: {PRIORITY_HINTS[phoneTab]}.</p>
        {phoneTab === "old" && canCleanUp && (
          <Button variant="outline" className="h-9 w-full" onClick={() => setCleanUpOpen(true)}>Clean up…</Button>
        )}
        {phoneGroup ? (
          phoneGroup.items.map((i) => <ApprovalCard key={i.id} item={i} priority={phoneTab} />)
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">Nothing here.</p>
        )}
      </div>

      <OnHoldSection items={onHold} />

      {canCleanUp && <CleanUpOldDialog items={oldItems} open={cleanUpOpen} onOpenChange={setCleanUpOpen} />}
    </div>
  );
}

export default function ApprovalsPage() {
  return (
    <Suspense fallback={null}>
      <Approvals />
    </Suspense>
  );
}

function Approvals() {
  const { user, loading: userLoading } = useCurrentUser();
  const userRole = user?.role ?? null;
  const userId = user?.id ?? null;
  const [requests, setRequests] = useState<ApprovalRequest[]>([]);
  const [history, setHistory] = useState<ApprovalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const isApprover = userRole === "admin" || userRole === "manager";
  // A sales rep keeps the requester view below and gets a Waiting for me tab for the VO addenda they may approve.
  const isSalesRep = userRole === "sales_rep";
  const [tab, setTab] = useState<string | null>(null);
  // ?item=<id> is a shared link to one request. It opens on whichever tab holds it for this viewer.
  const linked = useSearchParams().get(APPROVAL_LINK_PARAM);
  const mine = useMyRequests();
  const waiting = useWaitingForMe(false);
  const inWaiting = Boolean(findLinked(waiting.items, linked));
  const inMine = Boolean(findLinked(mine.data?.items ?? [], linked) || findLinked(mine.data?.lapsed ?? [], linked));
  const linkedGone = Boolean(linked) && waiting.loaded && mine.data !== null && !inWaiting && !inMine;
  const lapsedCount = mine.data?.lapsed.length ?? 0;
  const activeTab = tab ?? (inMine && !inWaiting ? "mine" : isApprover || isSalesRep ? "waiting" : "pending");

  const fetchData = useCallback(async () => {
    try {
      // People who can't approve track their own comp requests here.
      if (!isApprover) {
        const pendingRes = await fetch("/api/approval-requests?status=pending&limit=50");
        if (pendingRes.ok) {
          const json = await pendingRes.json();
          const all = (json.data || []) as ApprovalRequest[];
          setRequests(all.filter((r) => r.approval_type === "comp_request" && r.requested_by === userId));
        }
      }

      // Recent resolved (last 30 days)
      const historyRes = await fetch("/api/approval-requests?limit=100");
      if (historyRes.ok) {
        const json = await historyRes.json();
        const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const resolved = ((json.data || []) as ApprovalRequest[]).filter(
          (r) => (r.approval_type === "comp_request" || r.approval_type === "voucher_replacement" || ESCALATION_APPROVAL_TYPES.includes(r.approval_type))
            && r.status !== "pending"
            && new Date(r.created_at) > cutoff
            && (isApprover || r.requested_by === userId),
        );
        setHistory(resolved);
      }
    } finally {
      setLoading(false);
    }
  }, [isApprover, userId]);

  useEffect(() => {
    if (!userLoading && userRole !== null) fetchData();
  }, [userLoading, userRole, fetchData]);

  // Stay in sync with approvals recorded anywhere else in the app.
  useEffect(() => {
    return onApprovalChanged(() => { fetchData(); });
  }, [fetchData]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([fetchData(), mine.reload(), isApprover || isSalesRep ? waiting.reload() : Promise.resolve()]);
    setRefreshing(false);
  };

  return (
    <div className={`container py-6 space-y-5 ${isApprover ? "max-w-6xl" : "max-w-3xl"}`}>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <ClipboardCheck className="h-5 w-5 text-purple-600" />
            Approvals
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {isApprover
              ? "What each request is for, who asked and when, sorted by priority."
              : "Track the status of your approval requests."}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing} aria-label="Refresh">
          {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </Button>
      </div>

      {linkedGone && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          The request in that link isn&apos;t waiting for you. It may already have been decided or have expired.
        </p>
      )}

      {loading && !isApprover ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin mr-2" />
          <span className="text-sm">Loading…</span>
        </div>
      ) : (
        <Tabs value={activeTab} onValueChange={setTab}>
          <TabsList className={isApprover ? "" : "w-full"}>
            {isApprover || isSalesRep ? <TabsTrigger value="waiting" className={isSalesRep ? "flex-1" : ""}>Waiting for me</TabsTrigger> : null}
            {isApprover ? null : (
              <TabsTrigger value="pending" className="flex-1">
                Pending
                {requests.length > 0 && (
                  <Badge className="ml-2 text-[10px] bg-amber-100 text-amber-700 hover:bg-amber-100 border border-amber-200">{requests.length}</Badge>
                )}
              </TabsTrigger>
            )}
            <TabsTrigger value="mine" className={isApprover ? "" : "flex-1"}>
              My requests
              {lapsedCount > 0 && (
                <Badge className="ml-2 bg-red-700 text-[10px] text-white hover:bg-red-700" title={`${lapsedCount} expired`}>{lapsedCount}</Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="history" className={isApprover ? "" : "flex-1"}>
              Decided
              {history.length > 0 && <Badge variant="secondary" className="ml-2 text-[10px]">{history.length}</Badge>}
            </TabsTrigger>
          </TabsList>

          {isApprover || isSalesRep ? (
            <TabsContent value="waiting" className="mt-4">
              <WaitingForMe linked={linked} />
            </TabsContent>
          ) : null}
          {isApprover ? null : (
            <TabsContent value="pending" className="mt-4 space-y-3">
              {requests.length === 0 ? (
                <Card>
                  <CardContent className="py-12 text-center">
                    <CheckCircle2 className="h-10 w-10 text-green-400 mx-auto mb-3" />
                    <p className="text-sm font-medium">All clear</p>
                    <p className="text-xs text-muted-foreground mt-1">You have no requests waiting.</p>
                  </CardContent>
                </Card>
              ) : (
                requests.map((req) => <CompRequestRow key={req.id} req={req} canAct={false} onActed={fetchData} />)
              )}
            </TabsContent>
          )}

          <TabsContent value="mine" className="mt-4">
            <MyRequests data={mine.data} error={mine.error} linked={linked} />
          </TabsContent>

          <TabsContent value="history" className="mt-4 space-y-3">
            {history.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center">
                  <p className="text-sm text-muted-foreground">Nothing decided in the last 30 days.</p>
                </CardContent>
              </Card>
            ) : (
              history.map((req) =>
                ESCALATION_APPROVAL_TYPES.includes(req.approval_type) ? (
                  <EscalationApprovalRow key={req.id} req={req} canAct={false} onActed={fetchData} />
                ) : (
                  <CompRequestRow key={req.id} req={req} canAct={false} onActed={fetchData} />
                ),
              )
            )}
            {history.length > 0 && (
              <p className="text-xs text-center text-muted-foreground py-2">
                Comp, escalation and voucher requests decided in the last 30 days.
              </p>
            )}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

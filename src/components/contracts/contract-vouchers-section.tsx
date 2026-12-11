"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Wifi,
  Loader2,
  Ticket,
  AlertTriangle,
  Mail,
  CheckCircle2,
  XCircle,
  Eye,
  EyeOff,
  Send,
  RefreshCw,
  Link2,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { formatDate, getValidityLabel } from "@/lib/utils";
import { EmptyState } from "@/components/shared/empty-state";
import { TableSkeleton } from "@/components/shared/loading-skeleton";
import { VOUCHER_STATUS_LABELS, VOUCHER_STATUS_COLORS } from "@/lib/constants";
import { voucherDaysRemaining, VOUCHER_RENEWAL_WINDOW_DAYS } from "@/lib/voucher-validity";
import { VoucherReplaceDialog } from "./voucher-replace-dialog";
import { LinkRuijieVoucherDialog } from "./link-ruijie-voucher-dialog";

// ── Types ──────────────────────────────────────────────────────────────────────

interface Member {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  is_active: boolean;
}

interface VoucherIssuance {
  id: string;
  contract_id: string;
  voucher_id: string | null;
  member_id: string | null;
  seat_number: number;
  issued_at: string;
  valid_from: string;
  valid_until: string;
  revoked_at?: string;
  revoke_reason?: string;
  seat_occupant_email?: string;
  emailed_at?: string;
  is_active: boolean;
  replaces_issuance_id?: string;
  unifi_code?: string | null;
  voucher?: {
    id: string;
    voucher_code: string;
    status: string;
    metadata: Record<string, unknown>;
    validity_days?: number | null;
  };
}

interface ContractVouchersSectionProps {
  contractId: string;
  seats: number;
  contractStatus: string;
  startDate: string;
  endDate: string;
  tenureMonths?: number;
  signedDocumentId?: string;
  leadEmail?: string;
  locationId?: string;
  printerDepartmentId?: string;
  onDepartmentIdUpdate?: () => void;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function maskCode(code: string) {
  if (!code || code === "—" || code.length <= 2) return code;
  return "•".repeat(code.length - 2) + code.slice(-2);
}

function resolveCode(issuance: VoucherIssuance): string {
  return issuance.voucher?.voucher_code || issuance.unifi_code || "";
}

/** Validity label plus how many days the issued voucher still has, from its valid_until. */
function ValidityCell({ issuance }: { issuance: VoucherIssuance }) {
  const days = issuance.valid_until ? voucherDaysRemaining(issuance.valid_until) : null;
  const tone =
    days == null ? ""
    : days < 0 || days <= 7 ? "bg-red-100 text-red-800"
    : days <= VOUCHER_RENEWAL_WINDOW_DAYS ? "bg-amber-100 text-amber-800"
    : "bg-green-100 text-green-800";
  const label =
    days == null ? null
    : days < 0 ? `Expired ${-days}d ago`
    : days === 0 ? "Last day"
    : `${days} day${days === 1 ? "" : "s"} left`;
  return (
    <div className="flex flex-col items-start gap-1">
      {/* UniFi vouchers have no pool row, so the pool's validity label would read "Unclassified". */}
      {!issuance.unifi_code && (
        <Badge variant="outline" className="text-xs">{getValidityLabel(issuance.voucher?.validity_days)}</Badge>
      )}
      {label && (
        <Badge
          variant="secondary"
          className={`text-xs ${tone}`}
          title={`Works until ${formatDate(issuance.valid_until)}`}
        >
          {label}
        </Badge>
      )}
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export function ContractVouchersSection({
  contractId,
  seats,
  contractStatus,
  startDate: _startDate,
  endDate: _endDate,
  tenureMonths,
  signedDocumentId,
  leadEmail: _leadEmail,
  locationId,
  printerDepartmentId,
  onDepartmentIdUpdate,
}: ContractVouchersSectionProps) {
  const [members, setMembers] = useState<Member[]>([]);
  const [issuances, setIssuances] = useState<VoucherIssuance[]>([]);
  const [loading, setLoading] = useState(true);
  const [issuingMember, setIssuingMember] = useState<string | null>(null);
  const [issuingAll, setIssuingAll] = useState(false);
  // Issue failures show beside the button that was clicked, not in a toast that vanishes.
  const [issueErrors, setIssueErrors] = useState<Record<string, string>>({});
  const [issueAllError, setIssueAllError] = useState<string | null>(null);
  const [sendingIssuance, setSendingIssuance] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const { user: viewer } = useCurrentUser();
  const mayManage = canManageContractAccess(viewer?.role);
  const [inventoryCheck, setInventoryCheck] = useState<{
    loading: boolean;
    compatible: boolean;
    matchedGroup: string | null;
    availableCount: number;
    neededCount: number;
  }>({ loading: false, compatible: false, matchedGroup: null, availableCount: 0, neededCount: 0 });
  const [matchInfo, setMatchInfo] = useState<{
    matched_validity_days?: number | null;
    match_warning?: string | null;
  }>({});

  const [replaceDialog, setReplaceDialog] = useState<{
    open: boolean;
    issuanceId: string;
    seatNumber: number;
    voucherCode: string;
    seatEmail?: string;
  }>({ open: false, issuanceId: "", seatNumber: 0, voucherCode: "" });

  const [previewIssuance, setPreviewIssuance] = useState<VoucherIssuance | null>(null);

  const [isRuijieLocation, setIsRuijieLocation] = useState(false);
  const [linkDialog, setLinkDialog] = useState<{
    open: boolean;
    memberId?: string;
    memberName: string;
    seatNumber: number;
  }>({ open: false, memberName: "", seatNumber: 0 });

  // ── Data loading ─────────────────────────────────────────────────────────────

  const load = useCallback(async () => {
    setLoading(true);
    const params = showHistory ? "?show_history=true" : "";
    const [membersRes, issuancesRes] = await Promise.all([
      fetch(`/api/contracts/${contractId}/members`),
      fetch(`/api/contracts/${contractId}/vouchers${params}`),
    ]);

    if (membersRes.ok) {
      const json = await membersRes.json();
      setMembers((json.data ?? []).filter((m: Member) => m.is_active));
    }
    if (issuancesRes.ok) {
      const json = await issuancesRes.json();
      setIssuances(json.data ?? []);
    }
    setLoading(false);
  }, [contractId, showHistory]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!locationId) { setIsRuijieLocation(false); return; }
    fetch(`/api/locations/${locationId}`)
      .then((r) => r.json())
      .then((json) => setIsRuijieLocation(json.data?.wifi_voucher_mode === "ruijie_api"))
      .catch(() => setIsRuijieLocation(false));
  }, [locationId]);

  // ── Inventory check ──────────────────────────────────────────────────────────

  const activeIssuances = issuances.filter((i) => i.is_active);
  const issuedMemberIds = new Set(
    activeIssuances.map((i) => i.member_id).filter(Boolean) as string[]
  );
  const unissuedMembers = members.filter((m) => !issuedMemberIds.has(m.id));

  const checkInventory = useCallback(async (needed: number) => {
    if (!tenureMonths || needed <= 0) return;
    const targetDays = tenureMonths * 30;
    const tolerance = 0.20;
    const min = Math.floor(targetDays * (1 - tolerance));
    const max = Math.ceil(targetDays * (1 + tolerance));

    setInventoryCheck((p) => ({ ...p, loading: true }));
    try {
      const params = new URLSearchParams();
      if (locationId) params.set("location_id", locationId);
      const res = await fetch(`/api/vouchers/inventory?${params}`);
      if (res.ok) {
        const json = await res.json();
        const groups: { validity_days: number | null; available: number }[] = json.data || [];
        const compatible = groups
          .filter((g) => g.validity_days != null && g.validity_days >= min && g.validity_days <= max)
          .sort((a, b) => Math.abs((a.validity_days || 0) - targetDays) - Math.abs((b.validity_days || 0) - targetDays));
        if (compatible.length > 0) {
          const best = compatible[0];
          setInventoryCheck({
            loading: false,
            compatible: best.available >= needed,
            matchedGroup: getValidityLabel(best.validity_days),
            availableCount: best.available,
            neededCount: needed,
          });
        } else {
          setInventoryCheck({ loading: false, compatible: false, matchedGroup: null, availableCount: 0, neededCount: needed });
        }
      }
    } catch {
      setInventoryCheck((p) => ({ ...p, loading: false }));
    }
  }, [tenureMonths, locationId]);

  useEffect(() => {
    // Repository-mode inventory only — Ruijie packages aren't tracked in voucher_repository
    if (!loading && unissuedMembers.length > 0 && contractStatus === "active" && !isRuijieLocation) {
      checkInventory(unissuedMembers.length);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, unissuedMembers.length, contractStatus]);

  // ── Actions ──────────────────────────────────────────────────────────────────

  async function handleIssueMember(member: Member) {
    if (!member.email) {
      setIssueErrors((p) => ({ ...p, [member.id]: "Add an email to this member before issuing a voucher." }));
      return;
    }
    setIssuingMember(member.id);
    setIssueErrors((p) => { const { [member.id]: _cleared, ...rest } = p; return rest; });
    try {
      // Find the next available seat number
      const activeSeatNumbers = new Set(activeIssuances.map((i) => i.seat_number));
      let nextSeat = 1;
      while (activeSeatNumbers.has(nextSeat) && nextSeat <= seats) nextSeat++;

      const res = await fetch(`/api/contracts/${contractId}/vouchers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seat_number: nextSeat,
          seat_occupant_email: member.email,
          member_id: member.id,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setIssueErrors((p) => ({ ...p, [member.id]: json.error ?? "Failed to issue voucher" }));
        return;
      }
      setMatchInfo({ matched_validity_days: json.matched_validity_days, match_warning: json.match_warning });
      toast.success(`Voucher issued for ${member.name}`);
      await load();
    } finally {
      setIssuingMember(null);
    }
  }

  async function handleIssueAll() {
    const membersNeedingVouchers = unissuedMembers.filter((m) => !!m.email);
    if (membersNeedingVouchers.length === 0) {
      setIssueAllError("No members with email addresses need vouchers.");
      return;
    }
    setIssuingAll(true);
    setIssueAllError(null);
    try {
      let issued = 0;
      const activeSeatNumbers = new Set(activeIssuances.map((i) => i.seat_number));

      for (const member of membersNeedingVouchers) {
        let nextSeat = 1;
        while (activeSeatNumbers.has(nextSeat) && nextSeat <= seats) nextSeat++;
        activeSeatNumbers.add(nextSeat);

        const res = await fetch(`/api/contracts/${contractId}/vouchers`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            seat_number: nextSeat,
            seat_occupant_email: member.email,
            member_id: member.id,
          }),
        });
        if (res.ok) issued++;
        else {
          const json = await res.json();
          setIssueAllError(`Failed for ${member.name}: ${json.error ?? "Unknown error"}`);
          break;
        }
      }

      if (issued > 0) {
        toast.success(`${issued} voucher${issued !== 1 ? "s" : ""} issued`);
        await load();
      }
    } finally {
      setIssuingAll(false);
    }
  }

  async function handleSendEmail(issuanceId: string, email: string) {
    setSendingIssuance(issuanceId);
    try {
      const res = await fetch(`/api/contracts/${contractId}/vouchers/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuance_id: issuanceId, email }),
      });
      if (res.ok) {
        toast.success(`Voucher emailed to ${email}`);
        await load();
      } else {
        const json = await res.json();
        toast.error(json.error ?? "Failed to send email");
      }
    } finally {
      setSendingIssuance(null);
    }
  }

  // ── Derived state ─────────────────────────────────────────────────────────────

  const isContractActive = contractStatus === "active";
  const hasSignedDoc = !!signedDocumentId;
  const canIssue = mayManage && isContractActive && hasSignedDoc;
  const expectedValidity = tenureMonths ? tenureMonths * 30 : null;
  const historyIssuances = issuances.filter((i) => !i.is_active);

  // Build a map: member_id → active issuance
  const issuanceByMember = new Map<string, VoucherIssuance>();
  for (const iss of activeIssuances) {
    if (iss.member_id) issuanceByMember.set(iss.member_id, iss);
  }

  // Legacy issuances not linked to any member (issued before this change)
  const legacyIssuances = activeIssuances.filter((i) => !i.member_id);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base flex items-center gap-2">
          <Wifi className="h-4 w-4" />
          Vouchers
          {activeIssuances.length > 0 && (
            <Badge variant="secondary" className="ml-1">
              {activeIssuances.length} / {seats}
            </Badge>
          )}
        </CardTitle>
        <div className="flex items-center gap-2">
          {(issuances.length > 0 || historyIssuances.length > 0) && (
            <Button size="sm" variant="ghost" onClick={() => setShowHistory(!showHistory)} className="text-xs">
              {showHistory ? <EyeOff className="mr-1 h-3.5 w-3.5" /> : <Eye className="mr-1 h-3.5 w-3.5" />}
              {showHistory ? "Hide History" : "Show History"}
            </Button>
          )}
          {canIssue && unissuedMembers.filter((m) => !!m.email).length > 1 && (
            <>
              {issueAllError && (
                <p role="alert" className="max-w-xs text-right text-xs text-red-600">{issueAllError}</p>
              )}
              <Button size="sm" onClick={handleIssueAll} disabled={issuingAll}>
                {issuingAll
                  ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Issuing...</>
                  : <><Wifi className="mr-2 h-4 w-4" />Issue All</>
                }
              </Button>
            </>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {/* Printer Department ID */}
        {isContractActive && locationId && (
          <DepartmentIdCard
            contractId={contractId}
            departmentId={printerDepartmentId}
            onUpdate={onDepartmentIdUpdate}
          />
        )}

        {/* Signed document warning */}
        {isContractActive && !hasSignedDoc && !loading && (
          <div className="mb-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
            <p>Upload a signed contract document before issuing vouchers.</p>
          </div>
        )}

        {/* Match warning */}
        {matchInfo.match_warning && (
          <div className="mb-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
            <div>
              <p>{matchInfo.match_warning}</p>
              {matchInfo.matched_validity_days && (
                <p className="text-xs mt-1">
                  Matched: <Badge variant="outline" className="text-xs">{getValidityLabel(matchInfo.matched_validity_days)}</Badge>
                </p>
              )}
            </div>
          </div>
        )}

        {/* Inventory check */}
        {expectedValidity && isContractActive && unissuedMembers.length > 0 && !loading && !isRuijieLocation && (
          <div className="mb-2 rounded-md border p-3 space-y-1.5">
            <div className="text-xs text-muted-foreground flex items-center gap-1">
              Required type: <Badge variant="outline" className="text-xs ml-1 font-medium">{getValidityLabel(expectedValidity)}</Badge>
              <span className="ml-1">({tenureMonths}-month tenure)</span>
            </div>
            {inventoryCheck.loading ? (
              <div className="text-xs text-muted-foreground flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" /> Checking inventory…
              </div>
            ) : inventoryCheck.matchedGroup ? (
              inventoryCheck.compatible ? (
                <div className="text-xs text-green-700 flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {inventoryCheck.availableCount} compatible vouchers available ({inventoryCheck.matchedGroup})
                </div>
              ) : (
                <div className="text-xs text-amber-700 flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Only {inventoryCheck.availableCount} ({inventoryCheck.matchedGroup}) — need {inventoryCheck.neededCount}. Upload more.
                </div>
              )
            ) : inventoryCheck.neededCount > 0 ? (
              <div className="text-xs text-red-600 flex items-center gap-1">
                <XCircle className="h-3.5 w-3.5" />
                No compatible vouchers. Upload {getValidityLabel(expectedValidity)} vouchers.
              </div>
            ) : null}
          </div>
        )}

        {/* Member list */}
        {loading ? (
          <TableSkeleton rows={3} />
        ) : members.length === 0 ? (
          <EmptyState
            icon={Ticket}
            title="No members added"
            description="Add members in the Members & Access section above — they will appear here for voucher issuance."
          />
        ) : (
          <div className="rounded-md border overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="px-3 py-2.5 text-left font-medium">Member</th>
                  <th className="px-3 py-2.5 text-left font-medium hidden sm:table-cell">Email</th>
                  <th className="px-3 py-2.5 text-left font-medium">Voucher Code</th>
                  <th className="px-3 py-2.5 text-left font-medium hidden sm:table-cell">Validity</th>
                  <th className="px-3 py-2.5 text-left font-medium hidden lg:table-cell">Sent</th>
                  <th className="px-3 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const issuance = issuanceByMember.get(member.id);
                  const hasVoucher = !!issuance;
                  const voucherStatus = issuance?.voucher?.status || "issued";
                  const isIssuing = issuingMember === member.id;
                  const isSending = sendingIssuance === issuance?.id;
                  const hasEmail = !!member.email;

                  return (
                    <tr key={member.id} className="border-b hover:bg-muted/20 transition-colors">
                      <td className="px-3 py-3">
                        <div className="font-medium text-sm">{member.name}</div>
                        <div className="text-xs text-muted-foreground">{member.phone}</div>
                      </td>
                      <td className="px-3 py-3 hidden sm:table-cell text-xs text-muted-foreground">
                        {member.email ?? <span className="italic">No email</span>}
                      </td>
                      <td className="px-3 py-3 font-mono text-xs text-muted-foreground">
                        {hasVoucher
                          ? maskCode(resolveCode(issuance) || "—")
                          : <span className="italic text-muted-foreground/60">Not issued</span>
                        }
                      </td>
                      <td className="px-3 py-3 hidden sm:table-cell">
                        {hasVoucher ? <ValidityCell issuance={issuance} /> : "—"}
                      </td>
                      <td className="px-3 py-3 hidden lg:table-cell">
                        {hasVoucher && issuance.emailed_at ? (
                          <button
                            className="text-xs text-green-700 flex items-center gap-1 hover:underline cursor-pointer"
                            onClick={() => setPreviewIssuance(issuance)}
                            title="Preview sent email"
                          >
                            <Mail className="h-3 w-3" />Sent {formatDate(issuance.emailed_at)}
                          </button>
                        ) : hasVoucher ? (
                          <span className="text-xs text-muted-foreground">Not sent</span>
                        ) : "—"}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {!hasVoucher && issueErrors[member.id] && (
                            <p role="alert" className="max-w-[16rem] text-right text-xs text-red-600">{issueErrors[member.id]}</p>
                          )}
                          {!hasVoucher && canIssue && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-xs h-7"
                              onClick={() => handleIssueMember(member)}
                              disabled={isIssuing || issuingAll}
                              title={hasEmail ? `Issue voucher to ${member.email}` : "Add email to this member first"}
                            >
                              {isIssuing
                                ? <Loader2 className="h-3 w-3 animate-spin" />
                                : <><Ticket className="mr-1 h-3 w-3" />Issue</>
                              }
                            </Button>
                          )}
                          {!hasVoucher && canIssue && isRuijieLocation && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-xs h-7"
                              onClick={() => {
                                const activeSeatNumbers = new Set(activeIssuances.map((i) => i.seat_number));
                                let nextSeat = 1;
                                while (activeSeatNumbers.has(nextSeat) && nextSeat <= seats) nextSeat++;
                                setLinkDialog({ open: true, memberId: member.id, memberName: member.name, seatNumber: nextSeat });
                              }}
                              title="Link an already-issued Ruijie voucher (verified against the customer's device)"
                            >
                              <Link2 className="mr-1 h-3 w-3" />Link Existing
                            </Button>
                          )}
                          {hasVoucher && (
                            <>
                              <Badge
                                variant="secondary"
                                className={`text-xs ${VOUCHER_STATUS_COLORS[voucherStatus] || "bg-gray-100 text-gray-800"}`}
                              >
                                {VOUCHER_STATUS_LABELS[voucherStatus] || voucherStatus}
                              </Badge>
                              {mayManage && (
                                <>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 w-7 p-0"
                                    onClick={() => {
                                      if (!member.email) {
                                        toast.error(`${member.name} has no email address — update their profile to send`);
                                        return;
                                      }
                                      handleSendEmail(issuance.id, member.email);
                                    }}
                                    disabled={isSending}
                                    title={member.email ? `Send to ${member.email}` : "No email on member profile"}
                                  >
                                    {isSending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 w-7 p-0 text-orange-600 hover:text-orange-700"
                                    onClick={() => setReplaceDialog({
                                      open: true,
                                      issuanceId: issuance.id,
                                      seatNumber: issuance.seat_number,
                                      voucherCode: resolveCode(issuance),
                                      seatEmail: member.email ?? undefined,
                                    })}
                                    title="Replace voucher"
                                  >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                  </Button>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Legacy issuances — issued before member linkage was introduced */}
        {legacyIssuances.length > 0 && (
          <div className="mt-4">
            <p className="text-xs text-muted-foreground font-medium mb-2 uppercase tracking-wide">Previously issued (no member link)</p>
            <div className="rounded-md border overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="px-3 py-2 text-center font-medium w-16">Seat</th>
                    <th className="px-3 py-2 text-left font-medium">Email</th>
                    <th className="px-3 py-2 text-left font-medium">Code</th>
                    <th className="px-3 py-2 text-left font-medium hidden sm:table-cell">Validity</th>
                    <th className="px-3 py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {legacyIssuances.map((iss) => {
                    const voucherStatus = iss.voucher?.status || "issued";
                    const isSending = sendingIssuance === iss.id;
                    return (
                      <tr key={iss.id} className="border-b hover:bg-muted/20 transition-colors">
                        <td className="px-3 py-2.5 text-center text-muted-foreground">{iss.seat_number}</td>
                        <td className="px-3 py-2.5 text-xs text-muted-foreground">{iss.seat_occupant_email ?? <span className="italic">—</span>}</td>
                        <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground">{maskCode(resolveCode(iss) || "—")}</td>
                        <td className="px-3 py-2.5 hidden sm:table-cell">
                          <ValidityCell issuance={iss} />
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Badge variant="secondary" className={`text-xs ${VOUCHER_STATUS_COLORS[voucherStatus] || ""}`}>
                              {VOUCHER_STATUS_LABELS[voucherStatus] || voucherStatus}
                            </Badge>
                            {mayManage && (
                              <>
                                {iss.seat_occupant_email && (
                                  <Button
                                    size="sm" variant="ghost" className="h-7 w-7 p-0"
                                    onClick={() => handleSendEmail(iss.id, iss.seat_occupant_email!)}
                                    disabled={isSending}
                                    title={`Send to ${iss.seat_occupant_email}`}
                                  >
                                    {isSending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                                  </Button>
                                )}
                                <Button
                                  size="sm" variant="ghost" className="h-7 w-7 p-0 text-orange-600 hover:text-orange-700"
                                  onClick={() => setReplaceDialog({
                                    open: true,
                                    issuanceId: iss.id,
                                    seatNumber: iss.seat_number,
                                    voucherCode: resolveCode(iss),
                                    seatEmail: iss.seat_occupant_email,
                                  })}
                                  title="Replace voucher"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Replacement history */}
        {showHistory && historyIssuances.length > 0 && (
          <div className="mt-4">
            <p className="text-xs text-muted-foreground font-medium mb-2 uppercase tracking-wide">Replacement History</p>
            <div className="rounded-md border overflow-hidden opacity-60">
              <table className="w-full text-sm">
                <tbody>
                  {historyIssuances.map((iss) => (
                    <tr key={iss.id} className="border-b">
                      <td className="px-3 py-2 text-center text-xs text-muted-foreground w-12">{iss.seat_number}</td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">{iss.seat_occupant_email || "—"}</td>
                      <td className="px-3 py-2 font-mono text-xs line-through text-muted-foreground">{maskCode(iss.voucher?.voucher_code || "—")}</td>
                      <td className="px-3 py-2">
                        <Badge variant="secondary" className="bg-red-100 text-red-800 text-xs">Revoked</Badge>
                      </td>
                      <td className="px-3 py-2 text-right text-xs text-muted-foreground">
                        {iss.revoked_at ? formatDate(iss.revoked_at) : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Summary */}
        {!loading && activeIssuances.length > 0 && (
          <div className="flex items-center gap-4 text-xs text-muted-foreground pt-1">
            <span>{activeIssuances.length} of {seats} seat{seats !== 1 ? "s" : ""} issued</span>
            {unissuedMembers.length > 0 && (
              <span className="text-orange-600">{unissuedMembers.length} member{unissuedMembers.length !== 1 ? "s" : ""} without voucher</span>
            )}
          </div>
        )}
      </CardContent>

      <VoucherEmailPreviewDialog
        issuance={previewIssuance}
        onClose={() => setPreviewIssuance(null)}
      />

      <VoucherReplaceDialog
        open={replaceDialog.open}
        onOpenChange={(open) => setReplaceDialog((prev) => ({ ...prev, open }))}
        contractId={contractId}
        issuanceId={replaceDialog.issuanceId}
        seatNumber={replaceDialog.seatNumber}
        currentVoucherCode={replaceDialog.voucherCode}
        seatEmail={replaceDialog.seatEmail}
        onSuccess={load}
      />

      <LinkRuijieVoucherDialog
        open={linkDialog.open}
        onOpenChange={(open) => setLinkDialog((prev) => ({ ...prev, open }))}
        contractId={contractId}
        memberId={linkDialog.memberId}
        memberName={linkDialog.memberName}
        seatNumber={linkDialog.seatNumber}
        onSuccess={load}
      />
    </Card>
  );
}

// ── Email Preview Dialog ───────────────────────────────────────────────────────

function VoucherEmailPreviewDialog({
  issuance,
  onClose,
}: {
  issuance: VoucherIssuance | null;
  onClose: () => void;
}) {
  if (!issuance) return null;

  const code = resolveCode(issuance);
  const maskedCode = code ? maskCode(code) : "—";
  const validFrom = issuance.valid_from
    ? new Date(issuance.valid_from).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", year: "numeric", month: "short", day: "numeric" })
    : "—";
  const validUntil = issuance.valid_until
    ? new Date(issuance.valid_until).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", year: "numeric", month: "short", day: "numeric" })
    : "—";
  const recipient = issuance.seat_occupant_email || "—";
  const sentAt = issuance.emailed_at
    ? new Date(issuance.emailed_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })
    : null;

  return (
    <Dialog open={!!issuance} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-sm p-0 overflow-hidden">
        <DialogHeader className="px-4 pt-4 pb-0">
          <DialogTitle className="text-sm font-medium text-muted-foreground">
            Email Preview — Seat #{issuance.seat_number}
          </DialogTitle>
          {sentAt && (
            <p className="text-xs text-muted-foreground mt-0.5">Sent {sentAt} → {recipient}</p>
          )}
        </DialogHeader>

        {/* Email preview card */}
        <div className="mx-4 mb-4 mt-3 rounded-lg border overflow-hidden text-sm">
          {/* Header */}
          <div className="bg-[#015E65] px-4 py-3">
            <p className="text-white font-bold text-base">The WorkVilla</p>
            <p className="text-[#00AE6C] text-xs mt-0.5">Your WiFi Access Code</p>
          </div>

          {/* Body */}
          <div className="px-4 py-3 space-y-3 bg-white">
            <p className="text-gray-800 text-xs">Hello <span className="font-medium">{recipient.split("@")[0]}</span>,</p>
            <p className="text-gray-600 text-xs">Here is your personal internet access code for The WorkVilla (Seat #{issuance.seat_number}).</p>

            {/* Code box */}
            <div className="text-center py-3 px-4 bg-[#f0faf5] rounded-lg border-2 border-[#015E65]">
              <p className="text-[#015E65] text-xs mb-1">Your Voucher Code</p>
              <p className="text-[#015E65] font-bold text-xl tracking-widest font-mono">{maskedCode}</p>
            </div>

            {/* Validity */}
            <div className="border rounded divide-y text-xs">
              <div className="flex justify-between px-3 py-1.5">
                <span className="text-gray-500">Valid From</span>
                <span className="font-medium text-gray-800">{validFrom}</span>
              </div>
              <div className="flex justify-between px-3 py-1.5">
                <span className="text-gray-500">Valid Until</span>
                <span className="font-medium text-gray-800">{validUntil}</span>
              </div>
            </div>

            {/* WiFi instructions */}
            <div className="bg-gray-50 rounded-lg border px-3 py-2">
              <p className="text-[#015E65] text-xs font-semibold mb-1">How to Connect</p>
              <ol className="text-gray-600 text-xs space-y-0.5 list-decimal list-inside">
                <li>Connect to: <span className="font-semibold text-[#015E65]">Workvilla Clients</span></li>
                <li>A login page will appear in your browser</li>
                <li>Enter the voucher code above</li>
                <li>Click <span className="font-semibold">Connect</span> — you&apos;re online!</li>
              </ol>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Inline Department ID Card (unchanged) ──────────────────────────────────────

import { Input } from "@/components/ui/input";
import { Pencil } from "lucide-react";
import { useCurrentUser } from "@/providers/current-user-provider";
import { canEditContractDepartmentId } from "@/lib/contract-proposal-roles";
import { canManageContractAccess } from "@/lib/contract-proposal-roles";

function DepartmentIdCard({ contractId, departmentId, onUpdate }: { contractId: string; departmentId?: string; onUpdate?: () => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(departmentId || "");
  const [saving, setSaving] = useState(false);
  const { user } = useCurrentUser();

  const handleSave = async () => {
    setSaving(true);
    const res = await fetch(`/api/contracts/${contractId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ department_id: value.trim() || null }),
    });
    setSaving(false);
    if (res.ok) {
      toast.success(value.trim() ? "Department ID saved" : "Department ID cleared");
      setEditing(false);
      onUpdate?.();
    } else {
      const err = await res.json().catch(() => null);
      toast.error(err?.error || "Failed to save");
    }
  };

  return (
    <div className="mb-4 rounded-md border bg-muted/30 p-3 flex items-center gap-3">
      <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground shrink-0">
        <Ticket className="h-4 w-4" />
        Printer Dept ID:
      </div>
      {editing ? (
        <div className="flex items-center gap-2 flex-1">
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="e.g. DEPT-001"
            className="h-7 text-sm w-40"
            onKeyDown={(e) => e.key === "Enter" && handleSave()}
          />
          <Button size="sm" className="h-7 text-xs" onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
          </Button>
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setEditing(false); setValue(departmentId || ""); }}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2 flex-1">
          {departmentId
            ? <Badge variant="secondary" className="font-mono">{departmentId}</Badge>
            : <span className="text-xs text-muted-foreground">Not assigned</span>
          }
          {canEditContractDepartmentId(user?.role) && (
            <Button size="sm" variant="ghost" className="h-6 text-xs px-2" onClick={() => setEditing(true)}>
              <Pencil className="h-3 w-3 mr-1" />{departmentId ? "Edit" : "Assign"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

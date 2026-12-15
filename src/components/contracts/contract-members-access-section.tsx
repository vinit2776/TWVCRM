"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  UserPlus,
  Fingerprint,
  CreditCard,
  Send,
  Loader2,
  ShieldCheck,
  ShieldOff,
  Wifi,
  WifiOff,
  Trash2,
  Clock,
  CheckCircle2,
  SkipForward,
  DoorOpen,
  RefreshCw,
  Circle,
  KeyRound,
} from "lucide-react";
import { formatDate } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { RemoteFingerprintPanel } from "@/components/contracts/remote-fingerprint-panel";
import { useCurrentUser } from "@/providers/current-user-provider";
import { canManageContractAccess } from "@/lib/contract-proposal-roles";
import { accessState } from "@/lib/access-state";
import { EnrollmentHistory } from "@/components/cosec/enrollment-history";

// ── Member types ───────────────────────────────────────────────────────────────

interface DeviceAccess {
  device_id: string;
  enrollment_status: string;
  access_pin: string | null;
  nfc_card_number: string | null;
  provisioned_at: string | null;
  biometric_enrolled_at: string | null;
  blocked_at: string | null;
  device: { label: string } | null;
}

interface Member {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  is_active: boolean;
  created_at: string;
  access: DeviceAccess[];
}

interface Props {
  contractId: string;
  seats: number;
  contractStatus: string;
  /**
   * Show the Add Member button. The People & Access panel is now the one place
   * people are added, because adding here provisions door access and texts a
   * PIN straight away, before IT has issued anything. Defaults to true so any
   * other caller keeps today's behaviour.
   */
  allowAdd?: boolean;
}

// ── Wizard types ───────────────────────────────────────────────────────────────

interface WizardEntry {
  id: string;
  entity_id: string;
  user_type: string;
  cosec_ref_id: number;
  enrollment_status: string;
  access_pin: string | null;
  pin_issued_at: string | null;
  nfc_card_number: string | null;
  provisioned_at: string | null;
  biometric_enrolled_at: string | null;
  card_enrolled_at: string | null;
  /** When staff confirmed the fingerprint works at the door's slave exit unit. */
  exit_fingerprint_at?: string | null;
  has_exit_reader?: boolean;
  device_id: string;
  device_label: string;
  device_category: "entry_point" | "business_centre";
  supports_biometric: boolean;
  supports_card?: boolean;
  supports_pin?: boolean;
  entity_name: string | null;
  phone: string | null;
  first_access_at: string | null;
  last_seen_at: string | null;
  is_inside: boolean | null;
}

interface PersonGroup {
  entity_id: string;
  user_type: string;
  entity_name: string | null;
  phone: string | null;
  bestStatus: string;
  biometric_enrolled_at: string | null;
  nfc_card_number: string | null;
  access_pin: string | null;
  pin_issued_at: string | null;
  first_access_at: string | null;
  is_inside: boolean | null;
  last_seen_at: string | null;
  primaryEntry: WizardEntry;
  allEntries: WizardEntry[];
  // true if ANY entry-point device on this group supports biometric
  supports_biometric: boolean;
  // cards are issued here / the door has a keypad (default true)
  supports_card: boolean;
  supports_pin: boolean;
  // the door has a slave exit unit that holds its own fingerprints
  has_exit_reader: boolean;
  exit_fingerprint_at: string | null;
}

// ── Wizard helpers ─────────────────────────────────────────────────────────────

const STATUS_RANK: Record<string, number> = {
  fully_enrolled: 4,
  biometric_enrolled: 3,
  card_enrolled: 3,
  provisioned: 2,
  pending_enrollment: 1,
  pending: 1,
};

function bestEnrollmentStatus(entries: WizardEntry[]): string {
  return entries.reduce((best, e) => {
    return (STATUS_RANK[e.enrollment_status] ?? 0) > (STATUS_RANK[best] ?? 0)
      ? e.enrollment_status
      : best;
  }, "pending");
}

function buildWizardGroup(entityId: string, entryList: WizardEntry[]): PersonGroup {
  const primary =
    entryList.find((e) => e.device_category === "entry_point") ?? entryList[0];
  const best = bestEnrollmentStatus(entryList);
  const bioAt =
    entryList.map((e) => e.biometric_enrolled_at).filter(Boolean).sort()[0] ?? null;
  const card = entryList.find((e) => e.nfc_card_number)?.nfc_card_number ?? null;
  // Supports biometric if the primary entry-point device does.
  // Defaults true so existing data behaves as before until flag is set.
  const supportsBio = primary.supports_biometric ?? true;
  // Use the most recent pin_issued_at across all entries
  const pinIssuedAt = entryList
    .map((e) => e.pin_issued_at)
    .filter(Boolean)
    .sort()
    .reverse()[0] ?? null;
  return {
    entity_id: entityId,
    user_type: primary.user_type,
    entity_name: primary.entity_name,
    phone: primary.phone,
    bestStatus: best,
    biometric_enrolled_at: bioAt ?? null,
    nfc_card_number: card,
    access_pin: primary.access_pin,
    pin_issued_at: pinIssuedAt,
    first_access_at: primary.first_access_at,
    is_inside: primary.is_inside,
    last_seen_at: primary.last_seen_at,
    primaryEntry: primary,
    allEntries: entryList,
    supports_biometric: supportsBio,
    supports_card: primary.supports_card ?? true,
    supports_pin: primary.supports_pin ?? true,
    has_exit_reader: primary.has_exit_reader ?? false,
    exit_fingerprint_at: primary.exit_fingerprint_at ?? null,
  };
}

// ── Step panel ────────────────────────────────────────────────────────────────

function StepPanel({
  step,
  group,
  onRefresh,
  hideSkip = false,
}: {
  step: number;
  group: PersonGroup;
  onRefresh: () => void;
  /** Credentials are independent now, so there is nothing to skip past. */
  hideSkip?: boolean;
  // Note: step is always in 4-step space; NFC-only just skips step 2
}) {
  const [pinLoading, setPinLoading] = useState(false);
  const [cardLoading, setCardLoading] = useState(false);
  const [cardCountdown, setCardCountdown] = useState(0);

  const displayName = group.entity_name ?? "the member";
  const device = group.primaryEntry.device_label;

  async function sendPin() {
    setPinLoading(true);
    try {
      const res = await fetch("/api/cosec/send-enrollment-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member_id: group.entity_id }),
      });
      const json = await res.json();
      if (res.ok) toast.success(`Enrollment PIN emailed to ${json.email ?? displayName}`);
      else toast.error(json.error ?? "Failed to send PIN");
    } finally {
      setPinLoading(false);
    }
  }

  async function scanCard() {
    setCardLoading(true);
    let remaining = 20;
    setCardCountdown(remaining);
    const timer = setInterval(() => {
      remaining -= 1;
      setCardCountdown(remaining);
      if (remaining <= 0) clearInterval(timer);
    }, 1000);

    try {
      const res = await fetch("/api/cosec/assign-card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_user_id: group.primaryEntry.id }),
      });
      clearInterval(timer);
      const json = await res.json();
      if (res.ok) {
        toast.success(`Card ${json.cardNumber} assigned to ${displayName}`);
        onRefresh();
      } else {
        toast.error(json.error ?? "No card detected. Tap card on the reader.");
      }
    } finally {
      clearInterval(timer);
      setCardLoading(false);
      setCardCountdown(0);
    }
  }

  // A door with no keypad or display: nothing can be typed to begin, so head office starts it.
  if (step === 2 && !group.supports_pin) {
    return (
      <RemoteFingerprintPanel
        accessUserId={group.primaryEntry.id}
        personName={displayName}
        deviceLabel={device}
        onDone={onRefresh}
      />
    );
  }

  if (step === 2) {
    return (
      <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50/60 p-3.5 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <Fingerprint size={16} className="text-blue-600 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-blue-900">Step 2 — Fingerprint Enrollment</p>
            <p className="text-sm text-blue-700 mt-1 leading-relaxed">
              Ask <strong>{displayName}</strong> to walk up to the{" "}
              <strong>{device}</strong> device and{" "}
              <strong>type the PIN on the keypad</strong>. The device will then prompt
              them to scan their finger several times. The PIN is one-time only — after
              enrollment they just place their finger to enter.
            </p>
            {group.access_pin && (
              <div className="mt-2 inline-flex items-center gap-2 bg-white border border-blue-200 rounded px-3 py-1.5">
                <ShieldCheck size={13} className="text-blue-500" />
                <span className="text-xs text-muted-foreground">Enrollment PIN:</span>
                <span className="font-mono font-bold text-sm text-blue-800 tracking-widest">
                  {group.access_pin}
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
            <Button size="sm" variant="outline" disabled={pinLoading} onClick={sendPin} className="h-7 text-xs gap-1.5">
              {pinLoading ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
              Email PIN again
            </Button>
          <span className="text-xs text-muted-foreground">
            The system will auto-detect when enrollment is complete.
          </span>
        </div>
      </div>
    );
  }

  if (step === 3) {
    const nfcOnly = !group.supports_biometric;
    return (
      <div className="mt-3 rounded-lg border border-violet-100 bg-violet-50/50 p-3.5 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <CreditCard size={16} className="text-violet-600 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-violet-900">
              {nfcOnly ? "Step 2 — Issue NFC Access Card" : (
                <>Step 3 — Issue NFC Access Card{" "}<span className="text-violet-400 font-normal">(optional)</span></>
              )}
            </p>
            <p className="text-sm text-violet-700 mt-1 leading-relaxed">
              {nfcOnly
                ? <>Give <strong>{displayName}</strong> an NFC card — this is their <strong>primary access method</strong> for the <strong>{device}</strong> reader. Have a blank card ready, tap <strong>Scan Card Now</strong>, then immediately tap the card on the reader.</>
                : <>Give <strong>{displayName}</strong> an NFC card as a backup to their fingerprint. Have a blank card ready, tap <strong>Scan Card Now</strong>, then immediately tap the card on the <strong>{device}</strong> reader.</>
              }
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            size="sm"
            disabled={cardLoading}
            onClick={scanCard}
            className="h-7 text-xs gap-1.5 bg-violet-600 hover:bg-violet-700"
          >
            {cardLoading ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Waiting for card tap
                {cardCountdown > 0 && <span className="ml-1 opacity-75">{cardCountdown}s</span>}
              </>
            ) : (
              <><CreditCard size={12} />Scan Card Now</>
            )}
          </Button>
          {!cardLoading && !hideSkip && (nfcOnly ? (
            <span className="text-xs text-muted-foreground">
              or{" "}
              <button onClick={onRefresh} className="underline underline-offset-2 hover:text-foreground transition-colors">
                skip this step
              </button>
            </span>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={onRefresh} className="h-7 text-xs gap-1.5">
                <Fingerprint size={12} />Fingerprint only, no card
              </Button>
              <span className="text-xs text-muted-foreground">A card can be issued later.</span>
            </>
          ))}
        </div>
      </div>
    );
  }

  if (step === 4) {
    return (
      <div className="mt-3 rounded-lg border border-amber-100 bg-amber-50/50 p-3.5">
        <div className="flex items-start gap-2.5">
          <DoorOpen size={16} className="text-amber-600 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-amber-900">Step 4 — Verify First Access</p>
            <p className="text-sm text-amber-700 mt-1 leading-relaxed">
              Ask <strong>{displayName}</strong> to do a test scan at the{" "}
              <strong>{device}</strong> reader — fingerprint or card. Once they pass
              through, this step completes automatically.
            </p>
          </div>
        </div>
        <Button size="sm" variant="outline" className="mt-2.5 h-7 text-xs gap-1.5" onClick={onRefresh}>
          <RefreshCw size={12} />
          Check if done
        </Button>
      </div>
    );
  }

  return null;
}

// ── Per-member credentials ─────────────────────────────────────────────────────

/** Complete = the main credential is in place and the person has been through the door. A card is optional where there is a fingerprint reader. */
function isMemberComplete(group: PersonGroup): boolean {
  const fingerDone = !!group.biometric_enrolled_at || ["biometric_enrolled", "fully_enrolled"].includes(group.bestStatus);
  const main = group.supports_biometric ? fingerDone : !!group.nfc_card_number;
  // A door with its own exit unit is not finished until the print works there too.
  const exitOk = !(group.supports_biometric && group.has_exit_reader) || !!group.exit_fingerprint_at;
  return main && exitOk && !!group.first_access_at;
}

/** One credential line: what it is, whether it is in place and when, and an action to add it. */
function CredentialRow({
  icon, label, done, detail, actionLabel, open, onToggle, optional = false, children,
}: {
  icon: React.ReactNode; label: string; done: boolean; detail: string;
  actionLabel?: string; open?: boolean; onToggle?: () => void; optional?: boolean; children?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border p-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className={cn("w-7 h-7 rounded-full flex items-center justify-center shrink-0", done ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-500")}>
            {done ? <CheckCircle2 size={15} /> : icon}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-medium">{label}{optional && !done && <span className="ml-1.5 text-xs font-normal text-muted-foreground">optional</span>}</div>
            <div className={cn("text-xs", done ? "text-green-700" : "text-muted-foreground")}>{detail}</div>
          </div>
        </div>
        {!done && actionLabel && onToggle && (
          <Button size="sm" variant={open ? "outline" : "default"} className="h-7 text-xs" onClick={onToggle}>
            {open ? "Close" : actionLabel}
          </Button>
        )}
      </div>
      {open && !done && children}
    </div>
  );
}

/** The exit unit is a slave reader: the CRM cannot enrol on it or see what it holds, so staff do it on the unit and record it here. */
function ExitFingerprintPanel({ group, onDone }: { group: PersonGroup; onDone: () => void }) {
  const [saving, setSaving] = useState(false);
  async function confirm() {
    setSaving(true);
    try {
      const res = await fetch("/api/cosec/exit-fingerprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_user_id: group.primaryEntry.id, done: true }),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error ?? "Could not save"); return; }
      toast.success(`${group.entity_name ?? "Person"}'s exit fingerprint recorded`);
      onDone();
    } finally { setSaving(false); }
  }
  return (
    <div className="mt-3 space-y-2 text-xs text-muted-foreground">
      <ol className="list-decimal pl-4 space-y-1">
        <li>With <strong>{group.entity_name ?? "the person"}</strong> at the exit unit, enroll their fingerprint on the unit&apos;s own menu (their user ID is on the door record).</li>
        <li>Ask them to scan at the exit unit once. The door should open and show as an exit in the log.</li>
        <li>Then tap the button below. The CRM cannot check this unit itself, so it records who confirmed it and when.</li>
      </ol>
      <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={confirm}>
        {saving ? "Saving…" : "Confirmed at exit unit"}
      </Button>
    </div>
  );
}

function MemberLifecycle({
  group,
  onRefresh,
}: {
  group: PersonGroup;
  onRefresh: () => void;
}) {
  // Each credential is added on its own, in any order. Nothing waits on the other.
  const [open, setOpen] = useState<"finger" | "exit" | "card" | null>(null);
  const done = () => { setOpen(null); onRefresh(); };

  const fingerDone = !!group.biometric_enrolled_at || ["biometric_enrolled", "fully_enrolled"].includes(group.bestStatus);
  const cardDone = !!group.nfc_card_number;
  const cardAt = group.allEntries.map((e) => e.card_enrolled_at).filter(Boolean).sort()[0] ?? null;
  const door = group.primaryEntry.device_label;

  return (
    <div className="mt-3 border-t pt-3 space-y-2">
      <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Door access at {door}</div>

      {group.supports_biometric && (
        <CredentialRow
          icon={<Fingerprint size={15} />} label="Fingerprint" done={fingerDone}
          detail={fingerDone ? (group.biometric_enrolled_at ? `Enrolled ${formatDate(group.biometric_enrolled_at)}` : "Enrolled") : "Not enrolled yet"}
          actionLabel="Enroll fingerprint" open={open === "finger"} onToggle={() => setOpen(open === "finger" ? null : "finger")}
        >
          <StepPanel step={2} group={group} onRefresh={done} />
        </CredentialRow>
      )}

      {group.supports_biometric && group.has_exit_reader && (
        <CredentialRow
          icon={<Fingerprint size={15} />} label="Fingerprint at the exit unit" done={!!group.exit_fingerprint_at}
          detail={group.exit_fingerprint_at ? `Confirmed ${formatDate(group.exit_fingerprint_at)}` : "Not confirmed. The exit unit keeps its own fingerprints"}
          actionLabel="Confirm at exit unit" open={open === "exit"} onToggle={() => setOpen(open === "exit" ? null : "exit")}
        >
          <ExitFingerprintPanel group={group} onDone={done} />
        </CredentialRow>
      )}

      {group.supports_card && (
        <CredentialRow
          icon={<CreditCard size={15} />} label="NFC card" done={cardDone} optional={group.supports_biometric}
          detail={cardDone ? `Card ${group.nfc_card_number}${cardAt ? `, issued ${formatDate(cardAt)}` : ""}` : "No card issued"}
          actionLabel="Add card" open={open === "card"} onToggle={() => setOpen(open === "card" ? null : "card")}
        >
          <StepPanel step={3} group={group} onRefresh={done} hideSkip />
        </CredentialRow>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground pt-1">
        {group.first_access_at
          ? <span className="flex items-center gap-1"><DoorOpen size={11} className="text-green-500" />First entry {formatDate(group.first_access_at)}</span>
          : <span className="flex items-center gap-1"><DoorOpen size={11} />No entry yet</span>}
        {group.last_seen_at && (
          <span className={cn("flex items-center gap-1", group.is_inside ? "text-green-600" : "")}>
            <Wifi size={11} />
            {group.is_inside ? "Inside now" : `Last seen ${formatDate(group.last_seen_at)}`}
          </span>
        )}
      </div>
      <EnrollmentHistory accessUserIds={group.allEntries.map((e) => e.id)} />
    </div>
  );
}

// ── Member status badge ────────────────────────────────────────────────────────

const STATUS_BADGE: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  not_issued:         { label: "Door access not issued", variant: "outline" },
  pending:            { label: "Pending",           variant: "secondary" },
  provisioned:        { label: "Awaiting Enroll",   variant: "outline" },
  biometric_enrolled: { label: "Biometric Active",  variant: "default" },
  card_enrolled:      { label: "Card Active",       variant: "default" },
  fully_enrolled:     { label: "Fully Enrolled",    variant: "default" },
  blocked:            { label: "Blocked",           variant: "destructive" },
  deleted:            { label: "Removed",           variant: "secondary" },
};

function overallStatus(access: DeviceAccess[]): string {
  if (access.length === 0) return "not_issued";
  const statuses = access.map(a => a.enrollment_status);
  if (statuses.some(s => s === "fully_enrolled")) return "fully_enrolled";
  if (statuses.some(s => s === "biometric_enrolled")) return "biometric_enrolled";
  if (statuses.some(s => s === "card_enrolled")) return "card_enrolled";
  if (statuses.some(s => s === "blocked")) return "blocked";
  if (statuses.some(s => s === "provisioned")) return "provisioned";
  return "pending";
}

// ── Main component ─────────────────────────────────────────────────────────────

export function ContractMembersAccessSection({ contractId, seats, contractStatus, allowAdd = true }: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [wizardGroupMap, setWizardGroupMap] = useState<Map<string, PersonGroup>>(new Map());
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", email: "" });
  const [saving, setSaving] = useState(false);
  const [actionLoading, setActionLoading] = useState<Record<string, boolean>>({});
  const { user } = useCurrentUser();
  const mayManage = canManageContractAccess(user?.role);

  const load = useCallback(async () => {
    setLoading(true);
    const [membersRes, wizardRes] = await Promise.all([
      fetch(`/api/contracts/${contractId}/members`),
      fetch(`/api/contracts/${contractId}/cosec-wizard`),
    ]);

    if (membersRes.ok) {
      const json = await membersRes.json();
      setMembers((json.data ?? []).filter((m: Member) => m.is_active));
    }

    if (wizardRes.ok) {
      const json = await wizardRes.json();
      const entries: WizardEntry[] = json.data ?? [];
      const byEntity = new Map<string, WizardEntry[]>();
      for (const e of entries) {
        if (!byEntity.has(e.entity_id)) byEntity.set(e.entity_id, []);
        byEntity.get(e.entity_id)!.push(e);
      }
      const groupMap = new Map<string, PersonGroup>();
      for (const [entityId, entryList] of byEntity) {
        groupMap.set(entityId, buildWizardGroup(entityId, entryList));
      }
      setWizardGroupMap(groupMap);
    }

    setLoading(false);
  }, [contractId]);

  useEffect(() => { load(); }, [load]);

  async function handleAdd() {
    if (!form.name || !form.phone || !form.email.trim()) { toast.error("Name, phone and email are required"); return; }
    setSaving(true);
    try {
      const res = await fetch(`/api/contracts/${contractId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error ?? "Failed to add member"); return; }
      toast.success(`${form.name} added${contractStatus === "active" ? " — door PIN is being emailed" : ""}`);
      setDialogOpen(false);
      setForm({ name: "", phone: "", email: "" });
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function handleSendPin(member: Member) {
    setActionLoading(a => ({ ...a, [`pin_${member.id}`]: true }));
    try {
      const res = await fetch("/api/cosec/send-enrollment-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member_id: member.id }),
      });
      const json = await res.json();
      if (res.ok) toast.success(`Enrollment PIN emailed to ${json.email ?? member.name}`);
      else toast.error(json.error ?? "Failed to send PIN");
    } finally {
      setActionLoading(a => ({ ...a, [`pin_${member.id}`]: false }));
    }
  }

  async function handleIssuePin(member: Member, wizardGroup: PersonGroup) {
    setActionLoading(a => ({ ...a, [`pin_${member.id}`]: true }));
    try {
      const res = await fetch("/api/cosec/generate-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_user_id: wizardGroup.primaryEntry.id }),
      });
      const json = await res.json();
      if (res.ok) {
        if (json.email_sent) toast.success(`Access PIN emailed to ${member.email ?? member.name}`);
        else toast.warning(json.email_problem ?? "PIN issued but not emailed");
        await load();
      } else {
        toast.error(json.error ?? "Failed to issue PIN");
      }
    } finally {
      setActionLoading(a => ({ ...a, [`pin_${member.id}`]: false }));
    }
  }

  async function handleBlock(member: Member) {
    setActionLoading(a => ({ ...a, [`block_${member.id}`]: true }));
    try {
      const firstAccess = member.access[0];
      if (!firstAccess) { toast.error("No device access to block"); return; }
      const res = await fetch("/api/cosec/block-user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_user_id: firstAccess.device_id }),
      });
      if (res.ok) {
        const result = await res.json();
        if (result.queued) toast.warning(result.message); else toast.success("Access blocked");
        await load();
      }
      else toast.error("Failed to block");
    } finally {
      setActionLoading(a => ({ ...a, [`block_${member.id}`]: false }));
    }
  }

  async function handleRemove(member: Member) {
    if (!confirm(`Remove ${member.name}? This will also block their device access.`)) return;
    setActionLoading(a => ({ ...a, [`remove_${member.id}`]: true }));
    try {
      const res = await fetch(`/api/contracts/${contractId}/members`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member_id: member.id }),
      });
      if (res.ok) { toast.success(`${member.name} removed`); await load(); }
      else toast.error("Failed to remove");
    } finally {
      setActionLoading(a => ({ ...a, [`remove_${member.id}`]: false }));
    }
  }

  const activeCount = members.length;
  const canAdd = mayManage && allowAdd && (contractStatus === "active" || contractStatus === "draft");

  // Step legend — shown once at top when there are members with access
  const hasWizardData = wizardGroupMap.size > 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Fingerprint size={16} />
              Members &amp; Access Control
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-0.5">
              {activeCount} of {seats} seats filled · Each member gets WiFi voucher + biometric/card access
            </p>
          </div>
          {canAdd && activeCount < seats && (
            <Button size="sm" onClick={() => setDialogOpen(true)}>
              <UserPlus size={14} className="mr-1.5" />
              Add Member
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="pt-0 space-y-3">
        {/* Step legend — shown once when there's at least one enrollment */}
        {hasWizardData && (
          <div className="flex items-center gap-4 text-[11px] text-muted-foreground bg-muted/40 rounded-lg px-3 py-2">
            <span className="flex items-center gap-1">
              <CheckCircle2 size={11} className="text-green-500" /> Done
            </span>
            <span className="flex items-center gap-1">
              <div className="w-3.5 h-3.5 rounded-full bg-blue-600 flex items-center justify-center">
                <span className="text-[8px] text-white font-bold">→</span>
              </div>{" "}
              Action needed
            </span>
            <span className="flex items-center gap-1">
              <Circle size={11} className="text-border" /> Upcoming
            </span>
            <span className="flex items-center gap-1">
              <SkipForward size={11} className="text-slate-400" /> Optional / skipped
            </span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="animate-spin text-muted-foreground" size={22} />
          </div>
        ) : members.length === 0 ? (
          <div className="text-center py-10 text-muted-foreground">
            <Fingerprint size={36} className="mx-auto mb-2 opacity-25" />
            <p className="font-medium text-sm">No members added yet</p>
            <p className="text-xs mt-1">
              Add members to issue WiFi vouchers and set up biometric / NFC card access.
            </p>
          </div>
        ) : (
          members.map((member) => {
            const status = overallStatus(member.access);
            const badge  = STATUS_BADGE[status] ?? STATUS_BADGE.pending;
            const isPinLoading    = actionLoading[`pin_${member.id}`];
            const isBlockLoading  = actionLoading[`block_${member.id}`];
            const isRemoveLoading = actionLoading[`remove_${member.id}`];
            const isBlocked       = status === "blocked";
            const wizardGroup     = wizardGroupMap.get(member.id);
            const groupCaps       = wizardGroup ? { fingerprint: wizardGroup.supports_biometric, card: wizardGroup.supports_card } : null;
            const stateOf         = (st: string) => accessState({ status: st, caps: groupCaps, firstAccess: !!wizardGroup?.first_access_at });

            return (
              <div
                key={member.id}
                className={cn(
                  "rounded-lg border px-4 py-3",
                  isBlocked ? "opacity-60" : "",
                  wizardGroup && isMemberComplete(wizardGroup)
                    ? "border-green-200 bg-green-50/30"
                    : ""
                )}
              >
                {/* Identity + actions row */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm">{member.name}</span>
                      <Badge variant={badge.variant} className="text-xs">{stateOf(status).label}</Badge>
                      {wizardGroup && isMemberComplete(wizardGroup) && (
                        <Badge variant="outline" className="text-[10px] border-green-400 text-green-700 bg-green-50 gap-1">
                          <CheckCircle2 size={10} />
                          Complete
                        </Badge>
                      )}
                    </div>
                    {stateOf(status).next && (
                      <div className={cn("text-xs mt-1", stateOf(status).tone === "bad" ? "text-red-700" : "text-amber-700")}>
                        Next: {stateOf(status).next}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1 text-xs text-muted-foreground">
                      <span>{member.phone}</span>
                      {member.email && <span>{member.email}</span>}
                      {wizardGroup?.nfc_card_number && (
                        <span className="flex items-center gap-1 text-violet-600">
                          <CreditCard size={10} />
                          <span className="font-mono font-medium tracking-wide">{wizardGroup.nfc_card_number}</span>
                        </span>
                      )}
                      {wizardGroup?.pin_issued_at && (
                        <span className="flex items-center gap-1 text-amber-600">
                          <KeyRound size={10} />
                          PIN issued · {formatDate(wizardGroup.pin_issued_at)}
                        </span>
                      )}
                    </div>

                    {/* Per-device chips */}
                    {member.access.length > 0 && (
                      <div className="flex flex-wrap gap-2 mt-2">
                        {member.access.map((au) => {
                          const s = accessState({ status: au.enrollment_status, caps: groupCaps, firstAccess: !!wizardGroup?.first_access_at });
                          const isActive =
                            au.enrollment_status === "biometric_enrolled" ||
                            au.enrollment_status === "fully_enrolled" ||
                            au.enrollment_status === "card_enrolled";
                          return (
                            <div key={au.device_id} className="flex items-center gap-1 text-xs bg-muted/50 rounded px-2 py-0.5">
                              {isActive
                                ? <Wifi size={11} className="text-green-500" />
                                : au.enrollment_status === "blocked"
                                  ? <WifiOff size={11} className="text-red-400" />
                                  : <Clock size={11} className="text-muted-foreground" />
                              }
                              <span className="text-muted-foreground">
                                {(au.device as { label: string } | null)?.label ?? "Device"}
                              </span>
                              <span className={isActive ? "text-green-600 font-medium" : "text-muted-foreground"}>
                                {s.label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-1 shrink-0">
                    {/* Resend enrollment PIN — biometric devices only, during enrollment phase */}
                    {status === "provisioned" && wizardGroup?.supports_biometric !== false && wizardGroup?.supports_pin !== false && (
                      <Button
                        size="sm" variant="outline" className="text-xs h-7"
                        onClick={() => handleSendPin(member)}
                        disabled={isPinLoading}
                        title="Resend enrollment PIN"
                      >
                        {isPinLoading
                          ? <Loader2 size={13} className="animate-spin" />
                          : <><Send size={12} className="mr-1" />Resend PIN</>
                        }
                      </Button>
                    )}
                    {/* Issue access PIN — available for any provisioned/enrolled status */}
                    {wizardGroup && wizardGroup.supports_pin !== false && !isBlocked && !["pending", "not_issued", "deleted"].includes(status) && (
                      <Button
                        size="sm" variant="outline" className="text-xs h-7 gap-1"
                        onClick={() => handleIssuePin(member, wizardGroup)}
                        disabled={isPinLoading}
                        title="Issue a fallback access PIN — emailed to the member"
                      >
                        {isPinLoading
                          ? <Loader2 size={13} className="animate-spin" />
                          : <KeyRound size={12} />
                        }
                        Issue PIN
                      </Button>
                    )}
                    {!isBlocked && status !== "provisioned" && status !== "pending" && status !== "not_issued" && (
                      <Button
                        size="sm" variant="ghost" className="text-xs h-7 text-red-600 hover:text-red-700"
                        onClick={() => handleBlock(member)}
                        disabled={isBlockLoading}
                        title="Block device access"
                      >
                        {isBlockLoading ? <Loader2 size={13} className="animate-spin" /> : <ShieldOff size={13} />}
                      </Button>
                    )}
                    <Button
                      size="sm" variant="ghost" className="text-xs h-7 text-muted-foreground"
                      onClick={() => handleRemove(member)}
                      disabled={isRemoveLoading}
                      title="Remove member"
                    >
                      {isRemoveLoading ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                    </Button>
                  </div>
                </div>

                {/* Inline lifecycle per member */}
                {wizardGroup && (
                  <MemberLifecycle group={wizardGroup} onRefresh={load} />
                )}
              </div>
            );
          })
        )}
      </CardContent>

      {/* Add member dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Add Member</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="space-y-1.5">
              <Label>Full Name <span className="text-red-500">*</span></Label>
              <Input
                value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                placeholder="Ravi Kumar"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Phone <span className="text-red-500">*</span></Label>
              <Input
                value={form.phone}
                onChange={e => setForm(f => ({ ...f, phone: e.target.value }))}
                placeholder="9876543210"
                type="tel"
              />
              <p className="text-xs text-muted-foreground">Needed for the door PIN and the WiFi voucher</p>
            </div>
            <div className="space-y-1.5">
              <Label>Email <span className="text-red-600 text-xs">*</span></Label>
              <Input
                value={form.email}
                onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                placeholder="ravi@company.com"
                type="email"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleAdd} disabled={saving}>
              {saving && <Loader2 size={14} className="animate-spin mr-2" />}
              Add Member
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

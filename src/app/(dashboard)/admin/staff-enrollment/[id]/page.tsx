"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { CheckCircle2, CreditCard, Fingerprint, KeyRound, Loader2, RefreshCw, Send, XCircle } from "lucide-react";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { StaffCardPanel } from "@/components/staff-enrollment/staff-card-panel";
import { RemoteFingerprintPanel } from "@/components/contracts/remote-fingerprint-panel";
import { formatDate } from "@/lib/utils";
import type { EnrollmentStage } from "@/lib/staff-enrollment";

interface Target {
  id: string; device_id: string; state: "pending" | "done" | "failed"; attempts: number; last_error: string | null;
  last_attempt_at: string | null; done_at: string | null; device_label: string; location_name: string | null;
  reader: string | null; access_status: string | null; card_enrolled_at: string | null;
  biometric_enrolled_at: string | null; blocked_reason: string | null;
  access_user_id: string | null; caps: { fingerprint: boolean; card: boolean; pin: boolean } | null;
}
interface EventRow { id: string; kind: string; detail: string | null; created_at: string }
interface Detail {
  id: string; stage: EnrollmentStage; stage_label: string; pushed_at: string | null; cancelled_at: string | null;
  created_at: string; valid_until: string | null; verified_at: string | null; profile_name: string | null; created_by_name: string | null;
  employee: {
    id: string; full_name: string; phone: string | null; email: string | null; department: string | null;
    designation: string | null; cosec_ref_id: number | null; crm_user_id: string | null; location: { name: string } | null;
  };
  targets: Target[]; events: EventRow[];
}
interface PushResult { done: number; failed: { label: string; error: string }[] }

type StepKey = "details" | "access" | "devices" | "card" | "fingerprint" | "verified";
const STEP_LABEL: Record<StepKey, string> = {
  details: "Details", access: "Access", devices: "On devices", card: "Card", fingerprint: "Fingerprint", verified: "Verified",
};

/** The steps that apply: Card only where some door uses cards, Fingerprint only where some door has a reader. */
function stepsFor(targets: Target[]): StepKey[] {
  const steps: StepKey[] = ["details", "access", "devices"];
  if (targets.some(t => t.caps?.card)) steps.push("card");
  if (targets.some(t => t.caps?.fingerprint)) steps.push("fingerprint");
  steps.push("verified");
  return steps;
}

/** Index of the step the person is on now; the length means all done. */
function currentStep(steps: StepKey[], stage: EnrollmentStage): number {
  const key: StepKey | null = {
    not_pushed: "devices", partial: "devices",
    on_devices: steps.includes("card") ? "card" : steps.includes("fingerprint") ? "fingerprint" : "verified",
    card_saved: steps.includes("fingerprint") ? "fingerprint" : "verified",
    fingerprint: "verified", verified: null, cancelled: "details",
  }[stage] as StepKey | null;
  return key ? steps.indexOf(key) : steps.length;
}

export default function StaffEnrollmentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [last, setLast] = useState<PushResult | null>(null);
  const [pin, setPin] = useState<{ pin: string | null; works_at: string[]; no_keypad: string[] } | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [skipping, setSkipping] = useState<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await fetch(`/api/staff-enrollments/${id}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not load");
      setData(json.data as Detail);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // While some device has not taken it, keep the page fresh (the 5-minute cron retries in the background).
  const open = !!data && data.stage === "partial";
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => load(true), 20000);
    return () => clearInterval(t);
  }, [open, load]);

  async function skipDoor(deviceId: string, label: string) {
    if (!window.confirm(`Stop waiting on ${label}? This person will not be added there now. You can add them later from that door's page.`)) return;
    setSkipping(deviceId);
    try {
      const res = await fetch(`/api/staff-enrollments/${id}/skip-device`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_id: deviceId }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not skip");
      toast.success(`Stopped waiting on ${label}`);
      await load(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not skip");
    } finally {
      setSkipping(null);
    }
  }

  async function push() {
    setPushing(true);
    try {
      const res = await fetch(`/api/staff-enrollments/${id}/push`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Push failed");
      setLast(json as PushResult);
      if (json.failed.length === 0) toast.success(`On ${json.done} device(s)`);
      else toast.warning(`${json.done} done, ${json.failed.length} could not be reached. They will be retried.`);
      await load(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Push failed");
    } finally {
      setPushing(false);
    }
  }

  async function revealPin() {
    setPinBusy(true);
    try {
      const res = await fetch(`/api/staff-enrollments/${id}/pins`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not load the PIN");
      setPin(json);
      load(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the PIN");
    } finally {
      setPinBusy(false);
    }
  }

  async function cancel() {
    setCancelling(true);
    try {
      const res = await fetch(`/api/staff-enrollments/${id}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not cancel");
      toast.success("Cancelled");
      router.push("/admin/staff-enrollment");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not cancel");
      setCancelling(false);
    }
  }

  if (loading && !data) return <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (error && !data) return <Card><CardContent className="p-6 text-sm text-red-700">{error}</CardContent></Card>;
  if (!data) return null;

  const emp = data.employee;
  const failing = data.targets.filter(t => t.state === "failed");
  const pending = data.targets.filter(t => t.state !== "done");
  const cancelled = data.stage === "cancelled";
  const steps = stepsFor(data.targets);
  const idx = currentStep(steps, data.stage);

  return (
    <div className="space-y-4 max-w-3xl">
      <PageBreadcrumb current={{ label: emp.full_name }} fallbackParent={{ href: "/admin/staff-enrollment", label: "Staff Enrollment" }} />

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl font-semibold">{emp.full_name}</h1>
            <Badge className="border text-xs bg-muted">{data.stage_label}</Badge>
            {emp.crm_user_id
              ? <Badge className="bg-blue-50 text-blue-700 border-blue-200 border text-xs">CRM linked</Badge>
              : <Badge className="bg-gray-100 text-gray-600 border text-xs">Not a CRM user</Badge>}
            {emp.cosec_ref_id && <span className="text-xs text-muted-foreground font-mono">ref #{emp.cosec_ref_id}</span>}
          </div>
          <div className="text-sm text-muted-foreground">
            {[emp.designation, emp.department, emp.location?.name].filter(Boolean).join(" · ") || "No details"}
          </div>
          <div className="text-xs text-muted-foreground mt-1">
            {data.profile_name ?? "Default profile"}{data.valid_until ? `, until ${data.valid_until}` : ", no expiry"} · Saved {formatDate(data.created_at)}{data.created_by_name ? ` by ${data.created_by_name}` : ""}
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => load()}><RefreshCw className="h-3.5 w-3.5 mr-1" /> Refresh</Button>
      </div>

      {!cancelled && (
        <div className="flex gap-1.5">
          {steps.map((s, i) => (
            <div key={s} className={`flex-1 border-t-4 pt-1 text-xs ${i < idx ? "border-primary" : i === idx ? "border-amber-500 font-medium" : "border-gray-200 text-muted-foreground"}`}>
              {i + 1}. {STEP_LABEL[s]}
            </div>
          ))}
        </div>
      )}

      {data.stage === "not_pushed" && (
        <Card className="border-primary">
          <CardContent className="p-4 space-y-2">
            <div className="font-medium">Next: push {emp.full_name} to the devices</div>
            <p className="text-sm text-muted-foreground">
              Creates them on all {data.targets.length} selected device(s). Nothing has been sent yet. A device that is offline is retried automatically.
            </p>
            <div className="flex gap-2">
              <Button onClick={push} disabled={pushing}>{pushing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Send className="h-4 w-4 mr-2" />} Push to devices</Button>
              <Button variant="outline" onClick={cancel} disabled={cancelling || pushing}>Cancel enrollment</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {data.stage === "partial" && (
        <Card className="border-amber-300">
          <CardContent className="p-4 space-y-2">
            <div className="font-medium">{pending.length} of {data.targets.length} device(s) have not taken it yet</div>
            <p className="text-sm text-muted-foreground">
              {failing.length > 0
                ? "The CRM retries every 5 minutes on its own. Check the router and power at the site, or press retry."
                : "Waiting for the next push."}
            </p>
            <Button onClick={push} disabled={pushing}>{pushing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <RefreshCw className="h-4 w-4 mr-2" />} Retry pending devices</Button>
          </CardContent>
        </Card>
      )}

      {last && last.failed.length > 0 && (
        <Card className="border-red-200">
          <CardContent className="p-4 text-sm space-y-1">
            <div className="font-medium text-red-800">Could not reach {last.failed.length} device(s) on the last push</div>
            {last.failed.map(f => <div key={f.label} className="text-red-700">{f.label}: {f.error}</div>)}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-4">
          <div className="text-sm font-medium mb-2">Devices</div>
          <div className="space-y-2">
            {data.targets.map(t => (
              <div key={t.id} className="flex items-start justify-between gap-3 rounded-md border p-2.5 text-sm">
                <div className="min-w-0">
                  <div className="font-medium">{t.device_label} <span className="text-xs font-normal text-muted-foreground">· {t.location_name ?? "No location"} · {t.reader}</span></div>
                  {t.state === "failed" && <div className="text-xs text-red-700">{t.last_error} (attempt {t.attempts})</div>}
                  {t.blocked_reason === "crm_user_inactive" && <div className="text-xs text-amber-700">Suspended because the linked CRM login is inactive</div>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {t.card_enrolled_at && <span title="Card saved"><CreditCard className="h-4 w-4 text-purple-600" /></span>}
                  {t.biometric_enrolled_at && <span title="Fingerprint enrolled"><Fingerprint className="h-4 w-4 text-green-600" /></span>}
                  {t.state === "done" && <Badge className="bg-green-50 text-green-700 border-green-200 border text-xs"><CheckCircle2 className="h-3 w-3 mr-1" /> On device</Badge>}
                  {t.state === "pending" && <Badge className="bg-gray-100 text-gray-600 border text-xs">Pending</Badge>}
                  {t.state === "failed" && <Badge className="bg-red-50 text-red-700 border-red-200 border text-xs"><XCircle className="h-3 w-3 mr-1" /> Retrying</Badge>}
                  {t.state !== "done" && data.targets.some(o => o.device_id !== t.device_id && o.state === "done") && (
                    <Button size="sm" variant="outline" className="h-7 text-xs" disabled={skipping === t.device_id} onClick={() => skipDoor(t.device_id, t.device_label)}>
                      {skipping === t.device_id ? "Skipping…" : "Skip this door"}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {data.stage === "verified" && (
        <Card className="border-green-300 bg-green-50/50">
          <CardContent className="p-4 text-sm">
            <div className="font-medium text-green-800 flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4" /> Verified: {emp.full_name} has been let through a door</div>
            {data.verified_at && <div className="text-xs text-muted-foreground mt-0.5">First entry {new Date(data.verified_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</div>}
          </CardContent>
        </Card>
      )}

      {data.pushed_at && !cancelled && (() => {
        const live = data.targets.filter(t => t.state === "done" && !t.blocked_reason);
        const suspended = data.targets.filter(t => t.blocked_reason);
        const cardDoors = live.filter(t => t.caps?.card);
        const fingerDoors = live.filter(t => t.caps?.fingerprint && t.access_user_id);
        if (cardDoors.length === 0 && fingerDoors.length === 0 && suspended.length === 0) return null;
        return (
          <Card>
            <CardContent className="p-4 space-y-4">
              <div className="text-sm font-medium">Credentials</div>
              {suspended.length > 0 && (
                <div className="text-xs text-amber-700">
                  Suspended at {suspended.map(t => t.device_label).join(", ")} because the linked CRM login is inactive. Credentials cannot be added there until it is active.
                </div>
              )}
              {cardDoors.length > 0 && (
                <StaffCardPanel
                  enrollmentId={data.id} personName={emp.full_name}
                  devices={cardDoors.map(t => ({ device_id: t.device_id, label: t.device_label }))}
                  onDone={() => load(true)}
                />
              )}
              {fingerDoors.map(t => (
                <div key={t.id} className="space-y-1 border-t pt-3">
                  <div className="text-sm font-medium flex items-center gap-1.5"><Fingerprint className="h-4 w-4" /> Fingerprint at {t.device_label}</div>
                  {t.biometric_enrolled_at ? (
                    <div className="text-sm text-green-700 flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4" /> Enrolled {formatDate(t.biometric_enrolled_at)}</div>
                  ) : (
                    <RemoteFingerprintPanel
                      accessUserId={t.access_user_id!} personName={emp.full_name} deviceLabel={t.device_label}
                      onDone={() => load(true)}
                    />
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        );
      })()}

      {data.pushed_at && !cancelled && (
        <Card>
          <CardContent className="p-4 space-y-2">
            <div className="text-sm font-medium flex items-center gap-1.5"><KeyRound className="h-4 w-4" /> PIN</div>
            {!pin ? (
              <>
                <p className="text-xs text-muted-foreground">Shown to head office only, to read to the staff member. Each reveal is recorded.</p>
                <Button size="sm" variant="outline" onClick={revealPin} disabled={pinBusy}>{pinBusy && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />} Reveal PIN</Button>
              </>
            ) : pin.pin ? (
              <div className="text-sm">
                <span className="text-2xl font-mono font-semibold tracking-widest">{pin.pin}</span>
                <div className="text-xs text-muted-foreground mt-1">
                  Works at: {pin.works_at.join(", ") || "none"}.{pin.no_keypad.length > 0 && <> No keypad at: {pin.no_keypad.join(", ")}.</>}
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No PIN was issued: none of this person&apos;s doors has a keypad.</p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-4">
          <div className="text-sm font-medium mb-2">Timeline</div>
          {data.events.length === 0 ? <div className="text-sm text-muted-foreground">Nothing yet.</div> : (
            <div className="space-y-1.5 text-sm max-h-72 overflow-auto">
              {data.events.map(e => (
                <div key={e.id} className="flex gap-3 border-b pb-1.5 last:border-0">
                  <span className="text-xs text-muted-foreground shrink-0 w-28">{new Date(e.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  <span>{e.detail ?? e.kind}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

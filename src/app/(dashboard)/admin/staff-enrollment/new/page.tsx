"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { matchCrmUsers, type MatchUser } from "@/lib/employee-crm-match";
import { pinPlan, readerLabel } from "@/lib/device-capabilities";

interface Device {
  id: string; label: string; supports_biometric?: boolean | null; supports_card?: boolean | null;
  supports_pin?: boolean | null; location: { name: string } | null;
}
interface Profile { id: string; name: string; description: string | null; is_default: boolean }
interface Loc { id: string; name: string }
interface Emp { id: string; full_name: string; department: string | null; cosec_ref_id: number | null }

const STEPS = ["Person and CRM link", "Devices and access", "Review"];

export default function NewStaffEnrollmentPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [employeeId, setEmployeeId] = useState("");
  const [form, setForm] = useState({ full_name: "", phone: "", email: "", department: "", designation: "", location_id: "" });
  const [crmUserId, setCrmUserId] = useState("");

  const [devices, setDevices] = useState<Device[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profileId, setProfileId] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [locations, setLocations] = useState<Loc[]>([]);
  const [crmUsers, setCrmUsers] = useState<MatchUser[]>([]);
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());
  const [employees, setEmployees] = useState<Emp[]>([]);

  useEffect(() => {
    (async () => {
      const [dev, prof, loc, usr, emp, enr] = await Promise.all([
        supabase.from("cosec_devices").select("*, location:locations(name)").eq("is_enabled", true).eq("device_category", "entry_point").order("label"),
        supabase.from("employee_access_profiles").select("id, name, description, is_default").order("name"),
        supabase.from("locations").select("id, name").order("name"),
        supabase.from("users").select("id, full_name, email, phone, role, is_active").order("full_name"),
        supabase.from("employees").select("id, full_name, department, cosec_ref_id, crm_user_id, is_active").eq("is_active", true).order("full_name"),
        supabase.from("staff_enrollments").select("employee_id").is("cancelled_at", null),
      ]);
      const d = (dev.data ?? []) as unknown as Device[];
      setDevices(d);
      setPicked(new Set(d.map(x => x.id)));
      const p = (prof.data ?? []) as Profile[];
      setProfiles(p);
      setProfileId(p.find(x => x.is_default)?.id ?? "");
      setLocations((loc.data ?? []) as Loc[]);
      setCrmUsers((usr.data ?? []) as MatchUser[]);
      const empRows = (emp.data ?? []) as (Emp & { crm_user_id: string | null })[];
      setLinkedIds(new Set(empRows.map(e => e.crm_user_id).filter(Boolean) as string[]));
      const enrolled = new Set((enr.data ?? []).map(e => e.employee_id as string));
      setEmployees(empRows.filter(e => !enrolled.has(e.id)));
    })();
  }, [supabase]);

  const suggestions = useMemo(
    () => (mode === "new" ? matchCrmUsers({ full_name: form.full_name, email: form.email || null, phone: form.phone || null }, crmUsers, linkedIds) : []),
    [mode, form.full_name, form.email, form.phone, crmUsers, linkedIds]
  );
  const chosen = devices.filter(d => picked.has(d.id));
  const plan = pinPlan(chosen);

  const step1Ok = mode === "existing" ? !!employeeId : form.full_name.trim().length > 0;
  const step2Ok = chosen.length > 0;

  async function save() {
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        device_ids: chosen.map(d => d.id),
        access_profile_id: profileId || null,
        valid_until: validUntil || null,
      };
      if (mode === "existing") body.employee_id = employeeId;
      else {
        body.new_employee = {
          full_name: form.full_name.trim(),
          phone: form.phone || null, email: form.email || null,
          department: form.department || null, designation: form.designation || null,
          location_id: form.location_id || null, crm_user_id: crmUserId || null,
        };
      }
      const res = await fetch("/api/staff-enrollments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not save the enrollment");
      toast.success("Saved. Nothing is on a device until you push.");
      router.push(`/admin/staff-enrollment/${json.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the enrollment");
      setSaving(false);
    }
  }

  const field = (key: keyof typeof form, label: string, placeholder = "") => (
    <div className="space-y-1" key={key}>
      <Label className="text-sm">{label}</Label>
      <Input placeholder={placeholder} value={form[key]} onChange={e => setForm(p => ({ ...p, [key]: e.target.value }))} />
    </div>
  );

  return (
    <div className="max-w-2xl space-y-4">
      <PageBreadcrumb current={{ label: "Enroll staff" }} fallbackParent={{ href: "/admin/staff-enrollment", label: "Staff Enrollment" }} />
      <h1 className="text-xl font-semibold">Enroll staff</h1>

      <div className="flex gap-1.5">
        {STEPS.map((s, i) => (
          <div key={s} className={`flex-1 border-t-4 pt-1 text-xs ${i + 1 < step ? "border-primary" : i + 1 === step ? "border-amber-500 font-medium" : "border-gray-200 text-muted-foreground"}`}>
            {i + 1}. {s}
          </div>
        ))}
      </div>

      <Card>
        <CardContent className="p-5 space-y-4">
          {step === 1 && (
            <>
              <div className="flex gap-2">
                <Button size="sm" variant={mode === "new" ? "default" : "outline"} onClick={() => setMode("new")}>New staff member</Button>
                <Button size="sm" variant={mode === "existing" ? "default" : "outline"} onClick={() => setMode("existing")}>Existing employee</Button>
              </div>

              {mode === "existing" ? (
                <div className="space-y-1">
                  <Label className="text-sm">Employee (without a live enrollment)</Label>
                  <Select value={employeeId || "none"} onValueChange={v => setEmployeeId(v === "none" ? "" : v)}>
                    <SelectTrigger><SelectValue placeholder="Choose an employee" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Choose an employee</SelectItem>
                      {employees.map(e => <SelectItem key={e.id} value={e.id}>{e.full_name}{e.department ? ` · ${e.department}` : ""}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <>
                  <div className="grid sm:grid-cols-2 gap-3">
                    {field("full_name", "Full name *", "Priya Raman")}
                    <div className="space-y-1">
                      <Label className="text-sm">Home location</Label>
                      <Select value={form.location_id || "none"} onValueChange={v => setForm(p => ({ ...p, location_id: v === "none" ? "" : v }))}>
                        <SelectTrigger><SelectValue placeholder="Select location" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">None</SelectItem>
                          {locations.map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    {field("phone", "Phone")}
                    {field("email", "Email")}
                    {field("department", "Department")}
                    {field("designation", "Designation")}
                  </div>

                  <div className="space-y-2">
                    <Label className="text-sm">Is this person a CRM user?</Label>
                    <p className="text-xs text-muted-foreground">
                      We searched CRM users by email, phone and name. Nothing is linked unless you choose. If they have no CRM login, leave it on &quot;Not a CRM user&quot;.
                    </p>
                    {suggestions.map(m => (
                      <button
                        key={m.user.id} type="button" onClick={() => setCrmUserId(m.user.id)}
                        className={`w-full text-left rounded-md border p-2.5 text-sm ${crmUserId === m.user.id ? "border-primary bg-primary/5" : ""}`}
                      >
                        <div className="font-medium">Link to {m.user.full_name} <span className="text-xs font-normal text-muted-foreground">· {m.user.role}</span></div>
                        <div className="text-xs text-muted-foreground">{[m.user.email, m.user.phone].filter(Boolean).join(" · ")} · matched on {m.reasons.join(", ")}</div>
                        {!m.user.is_active && <div className="text-xs text-amber-700">CRM login is inactive: this person will be created on devices as suspended until it is activated.</div>}
                      </button>
                    ))}
                    <button
                      type="button" onClick={() => setCrmUserId("")}
                      className={`w-full text-left rounded-md border p-2.5 text-sm ${crmUserId === "" ? "border-primary bg-primary/5" : ""}`}
                    >
                      <div className="font-medium">Not a CRM user</div>
                      <div className="text-xs text-muted-foreground">Standalone staff record. No link. You can link later from Employees.</div>
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <div className="space-y-2">
                <Label className="text-sm">Devices: the person is created on each one you keep ticked</Label>
                {devices.length === 0 && <div className="text-sm text-muted-foreground">No enabled entry-point devices.</div>}
                {devices.map(d => (
                  <label key={d.id} className="flex items-start gap-2.5 rounded-md border p-2.5 text-sm cursor-pointer">
                    <input
                      type="checkbox" className="mt-1" checked={picked.has(d.id)}
                      onChange={e => setPicked(prev => { const n = new Set(prev); if (e.target.checked) n.add(d.id); else n.delete(d.id); return n; })}
                    />
                    <span>
                      <span className="font-medium">{d.label}</span>
                      <span className="text-muted-foreground"> · {d.location?.name ?? "No location"} · {readerLabel(d)}</span>
                    </span>
                  </label>
                ))}
                <p className="text-xs text-muted-foreground">
                  A device that is offline now is retried every 15 minutes. Unticked devices are left out. A device added to the system later receives this person automatically.
                </p>
                {chosen.length > 0 && (
                  <div className="rounded-md border bg-muted/30 p-2.5 text-xs">
                    {plan.issuePin
                      ? <>A PIN will be issued. It works at: {plan.pinDoors.map(d => d.label).join(", ")}.{plan.noPinDoors.length > 0 && <> No keypad at: {plan.noPinDoors.map(d => d.label).join(", ")}.</>}</>
                      : <>No PIN will be issued: none of these doors has a keypad.</>}
                  </div>
                )}
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-sm">Access profile (time windows)</Label>
                  <Select value={profileId || "none"} onValueChange={v => setProfileId(v === "none" ? "" : v)}>
                    <SelectTrigger><SelectValue placeholder="Default" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Default profile</SelectItem>
                      {profiles.map(p => <SelectItem key={p.id} value={p.id}>{p.name}{p.description ? ` · ${p.description}` : ""}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-sm">Valid until (optional)</Label>
                  <Input type="date" value={validUntil} onChange={e => setValidUntil(e.target.value)} />
                </div>
              </div>
            </>
          )}

          {step === 3 && (
            <div className="space-y-2 text-sm">
              <div><span className="text-muted-foreground">Person: </span>
                <b>{mode === "existing" ? (employees.find(e => e.id === employeeId)?.full_name ?? "") : form.full_name}</b>
              </div>
              {mode === "new" && (
                <div><span className="text-muted-foreground">CRM link: </span>
                  {crmUserId ? `Linked to ${crmUsers.find(u => u.id === crmUserId)?.full_name ?? "a CRM user"}` : "Not a CRM user"}
                </div>
              )}
              <div><span className="text-muted-foreground">Devices: </span>{chosen.map(d => d.label).join(", ")}</div>
              <div><span className="text-muted-foreground">Access: </span>
                {profiles.find(p => p.id === profileId)?.name ?? "Default profile"}{validUntil ? `, until ${validUntil}` : ", no expiry"}
              </div>
              <div className="rounded-md border bg-muted/30 p-2.5 text-xs">
                Saving does not touch any device. You push to the devices from the next screen.
              </div>
            </div>
          )}

          <div className="flex justify-between pt-2">
            <Button variant="outline" disabled={step === 1 || saving} onClick={() => setStep(s => s - 1)}>Back</Button>
            {step < 3 ? (
              <Button disabled={(step === 1 && !step1Ok) || (step === 2 && !step2Ok)} onClick={() => setStep(s => s + 1)}>Next</Button>
            ) : (
              <Button disabled={saving} onClick={save}>
                {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />} Save enrollment
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

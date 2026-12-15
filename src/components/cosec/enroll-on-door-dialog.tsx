"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Loader2, UserPlus } from "lucide-react";

type Pick = { key: string; label: string; sub: string; body: Record<string, string> };

/**
 * Enroll a person on this door. Anyone can be picked: an existing employee, or a CRM user who has
 * no staff record yet (one is created for them). Saves and sends to the door, then opens the
 * tracker for the fingerprint and card steps.
 */
export function EnrollOnDoorDialog({ deviceId, deviceLabel, locationName }: { deviceId: string; deviceLabel: string; locationName: string | null }) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<Pick[]>([]);
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<Pick | null>(null);
  const [alsoLocation, setAlsoLocation] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || people.length > 0) return;
    (async () => {
      const [emp, usr] = await Promise.all([
        supabase.from("employees").select("id, full_name, department, crm_user_id").eq("is_active", true).order("full_name"),
        supabase.from("users").select("id, full_name, email, role").eq("is_active", true).order("full_name"),
      ]);
      const employees = (emp.data ?? []) as { id: string; full_name: string; department: string | null; crm_user_id: string | null }[];
      const linked = new Set(employees.map(e => e.crm_user_id).filter(Boolean) as string[]);
      const list: Pick[] = [
        ...employees.map(e => ({ key: `e:${e.id}`, label: e.full_name, sub: [e.department, e.crm_user_id ? "CRM user" : "Employee"].filter(Boolean).join(" · "), body: { employee_id: e.id } })),
        ...((usr.data ?? []) as { id: string; full_name: string; email: string | null; role: string }[])
          .filter(u => !linked.has(u.id))
          .map(u => ({ key: `u:${u.id}`, label: u.full_name, sub: `CRM user · ${u.role}${u.email ? ` · ${u.email}` : ""}`, body: { crm_user_id: u.id } })),
      ];
      setPeople(list.sort((a, b) => a.label.localeCompare(b.label)));
    })();
  }, [open, people.length, supabase]);

  const shown = people.filter(p => !q.trim() || `${p.label} ${p.sub}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 40);

  async function save() {
    if (!chosen) return;
    setSaving(true);
    try {
      const res = await fetch("/api/staff-enrollments/on-door", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: deviceId, also_at_location: alsoLocation, ...chosen.body }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not enroll");
      const failed = (json.failed ?? []) as { label: string }[];
      toast.success(failed.length ? `Saved. ${failed.map(f => f.label).join(", ")} did not answer and will be retried every 5 minutes.` : "Sent to the door.");
      router.push(`/admin/staff-enrollment/${json.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not enroll");
      setSaving(false);
    }
  }

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}><UserPlus size={14} className="mr-1" />Enroll a person</Button>
      <Dialog open={open} onOpenChange={v => { if (!saving) setOpen(v); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Enroll a person on {deviceLabel}</DialogTitle>
            <DialogDescription>Only this door{locationName ? ` (${locationName})` : ""}, unless you tick the box below. Fingerprint and card steps follow on the next screen.</DialogDescription>
          </DialogHeader>
          <Input placeholder="Search employees and CRM users" value={q} onChange={e => setQ(e.target.value)} />
          <div className="max-h-64 overflow-auto space-y-1.5">
            {people.length === 0 && <div className="text-sm text-muted-foreground p-2">Loading people…</div>}
            {shown.map(p => (
              <button
                key={p.key} type="button" onClick={() => setChosen(p)}
                className={`w-full text-left rounded-md border p-2 text-sm ${chosen?.key === p.key ? "border-primary bg-primary/5" : ""}`}
              >
                <div className="font-medium">{p.label}</div>
                <div className="text-xs text-muted-foreground">{p.sub}</div>
              </button>
            ))}
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={alsoLocation} onChange={e => setAlsoLocation(e.target.checked)} />
            <span>Also add to the other entry doors at {locationName ?? "this location"}</span>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={save} disabled={!chosen || saving}>{saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}Enroll {chosen ? chosen.label : ""}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PageBreadcrumb } from "@/components/page-breadcrumb";

interface Manager { id: string; full_name: string; email: string; location_ids: string[] }
interface Location { id: string; name: string }

export default function DoorOpeningAccessPage() {
  const [managers, setManagers] = useState<Manager[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/admin/door-open-grants");
    const data = await res.json();
    if (!res.ok) { setError(data.error ?? "Could not load"); setLoading(false); return; }
    setManagers(data.managers);
    setLocations(data.locations);
    setLoading(false);
  }
  useEffect(() => { load(); }, []);

  function toggle(managerId: string, locationId: string) {
    setManagers((list) => list.map((m) => m.id !== managerId ? m : {
      ...m,
      location_ids: m.location_ids.includes(locationId)
        ? m.location_ids.filter((l) => l !== locationId)
        : [...m.location_ids, locationId],
    }));
  }

  async function save(m: Manager) {
    setSaving(m.id);
    try {
      const res = await fetch("/api/admin/door-open-grants", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: m.id, location_ids: m.location_ids }),
      });
      const data = await res.json();
      if (res.ok) toast.success(`Saved door opening for ${m.full_name}`);
      else toast.error(data.error ?? "Could not save");
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageBreadcrumb resetTo={{ label: "Door Opening Access" }} />
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Door Opening Access</h1>
        <p className="text-sm text-muted-foreground">
          Who can open doors from the CRM. Admin, manager, IT manager and IT technician can open every door at every location.
          Floor managers can open the doors of the locations ticked here, and nothing else. Every open asks for a reason and is logged.
        </p>
      </div>

      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {managers.map((m) => (
        <div key={m.id} className="rounded-xl border bg-card p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="font-semibold">{m.full_name}</span>{" "}
              <Badge variant="secondary">Floor manager</Badge>
              <div className="text-xs text-muted-foreground">{m.email}</div>
            </div>
            <Button size="sm" onClick={() => save(m)} disabled={saving === m.id}>
              {saving === m.id && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save
            </Button>
          </div>
          <div className="mt-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Can open doors at ({m.location_ids.length} of {locations.length})
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {locations.map((l) => (
              <label key={l.id} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={m.location_ids.includes(l.id)}
                  onChange={() => toggle(m.id, l.id)}
                />
                {l.name}
              </label>
            ))}
          </div>
        </div>
      ))}
      {!loading && !error && managers.length === 0 && (
        <p className="text-sm text-muted-foreground">No active floor managers.</p>
      )}
    </div>
  );
}

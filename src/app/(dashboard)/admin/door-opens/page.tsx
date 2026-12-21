"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { DOOR_OPEN_REASON_LABEL } from "@/lib/door-open";

interface LogRow {
  id: string;
  device_id: string;
  device_label: string;
  location_id: string | null;
  location_name: string | null;
  opened_by_name: string;
  opened_by_role: string | null;
  reason_code: string;
  note: string | null;
  result: "opened" | "failed";
  error: string | null;
  created_at: string;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

export default function DoorOpensPage() {
  const [rows, setRows] = useState<LogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [location, setLocation] = useState("all");
  const [result, setResult] = useState("all");

  useEffect(() => {
    fetch("/api/cosec/door-opens?limit=500")
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => { if (ok) setRows(d.data ?? []); else setError(d.error ?? "Could not load"); })
      .finally(() => setLoading(false));
  }, []);

  const locations = [...new Set(rows.map((r) => r.location_name).filter((n): n is string => !!n))].sort();
  const shown = rows.filter((r) => (location === "all" || r.location_name === location) && (result === "all" || r.result === result));

  return (
    <div className="space-y-6">
      <PageBreadcrumb resetTo={{ label: "Door Opens" }} />
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Door Opens</h1>
        <p className="text-sm text-muted-foreground">
          Every time someone opened a door from the CRM, with their reason. Failed attempts are listed too. Records cannot be edited or deleted.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <select className="rounded-md border bg-background px-3 py-2 text-sm" value={location} onChange={(e) => setLocation(e.target.value)}>
          <option value="all">All locations</option>
          {locations.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
        <select className="rounded-md border bg-background px-3 py-2 text-sm" value={result} onChange={(e) => setResult(e.target.value)}>
          <option value="all">Opened and failed</option>
          <option value="opened">Opened</option>
          <option value="failed">Failed</option>
        </select>
      </div>

      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !error && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                <th className="p-3">When</th><th className="p-3">Door</th><th className="p-3">Opened by</th><th className="p-3">Reason</th><th className="p-3">Result</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-b align-top last:border-0">
                  <td className="p-3 whitespace-nowrap">{when(r.created_at)}</td>
                  <td className="p-3">{r.device_label}<div className="text-xs text-muted-foreground">{r.location_name}</div></td>
                  <td className="p-3">{r.opened_by_name}</td>
                  <td className="p-3">{DOOR_OPEN_REASON_LABEL[r.reason_code] ?? r.reason_code}{r.note && <div className="text-xs text-muted-foreground">{r.note}</div>}</td>
                  <td className="p-3">
                    {r.result === "opened"
                      ? <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Opened</Badge>
                      : <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Failed</Badge>}
                    {r.error && <div className="mt-1 text-xs text-muted-foreground">{r.error}</div>}
                  </td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">No door opens yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

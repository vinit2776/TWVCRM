"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Clock, Fingerprint, Loader2, Plus, RefreshCw, UserPlus } from "lucide-react";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { pushTrailEntry } from "@/lib/nav-trail";
import { formatDate } from "@/lib/utils";
import type { EnrollmentStage } from "@/lib/staff-enrollment";

interface BoardRow {
  id: string;
  stage: EnrollmentStage;
  stage_label: string;
  employee: {
    id: string; full_name: string; department: string | null; designation: string | null;
    cosec_ref_id: number | null; crm_linked: boolean; location_name: string | null;
  };
  targets_total: number;
  targets_done: number;
  targets_failed: number;
  created_by_name: string | null;
  created_at: string;
  pushed_at: string | null;
}

const STAGE_STYLE: Record<EnrollmentStage, string> = {
  not_pushed: "bg-gray-100 text-gray-700 border-gray-200",
  partial: "bg-amber-50 text-amber-800 border-amber-200",
  on_devices: "bg-blue-50 text-blue-700 border-blue-200",
  card_saved: "bg-purple-50 text-purple-700 border-purple-200",
  fingerprint: "bg-green-50 text-green-700 border-green-200",
  verified: "bg-green-100 text-green-800 border-green-300",
  cancelled: "bg-gray-100 text-gray-400 border-gray-200",
};

const NEEDS_ACTION = new Set<EnrollmentStage>(["not_pushed", "partial"]);

export default function StaffEnrollmentBoardPage() {
  const [rows, setRows] = useState<BoardRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [location, setLocation] = useState("All");
  const [showCancelled, setShowCancelled] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/staff-enrollments");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not load enrollments");
      setRows(json.data as BoardRow[]);
      setError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not load enrollments";
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const locations = useMemo(
    () => ["All", ...Array.from(new Set(rows.map(r => r.employee.location_name).filter(Boolean) as string[])).sort()],
    [rows]
  );
  const visible = rows.filter(r =>
    (showCancelled || r.stage !== "cancelled") && (location === "All" || r.employee.location_name === location)
  );
  const live = rows.filter(r => r.stage !== "cancelled");
  const stats = [
    { label: "Needs action now", value: live.filter(r => NEEDS_ACTION.has(r.stage)).length, icon: AlertTriangle },
    { label: "Devices failing", value: live.filter(r => r.targets_failed > 0).length, icon: Clock },
    { label: "Credential saved, no entry yet", value: live.filter(r => r.stage === "card_saved" || r.stage === "fingerprint").length, icon: Fingerprint },
    { label: "Verified (entered)", value: live.filter(r => r.stage === "verified").length, icon: CheckCircle2 },
    { label: "All live enrollments", value: live.length, icon: UserPlus },
  ];

  return (
    <div className="space-y-4">
      <PageBreadcrumb resetTo={{ label: "Staff Enrollment" }} />
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold">Staff enrollment</h1>
          <p className="text-sm text-muted-foreground">
            Put staff on the door devices from head office. Separate from contract members.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <Button size="sm" asChild>
            <Link href="/admin/staff-enrollment/new"><Plus className="h-3.5 w-3.5 mr-1" /> Enroll staff</Link>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {stats.map(s => (
          <Card key={s.label} className="p-0">
            <CardContent className="p-4 flex items-center gap-3">
              <s.icon className="h-5 w-5 text-muted-foreground shrink-0" />
              <div>
                <div className="text-lg font-semibold">{s.value}</div>
                <div className="text-xs text-muted-foreground">{s.label}</div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {locations.map(l => (
          <Button key={l} size="sm" variant={location === l ? "default" : "outline"} onClick={() => setLocation(l)}>{l}</Button>
        ))}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={showCancelled} onChange={e => setShowCancelled(e.target.checked)} /> Show cancelled
        </label>
      </div>

      {loading && rows.length === 0 ? (
        <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : error && rows.length === 0 ? (
        <Card><CardContent className="p-6 text-sm text-red-700">{error}</CardContent></Card>
      ) : visible.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center space-y-2">
            <UserPlus className="h-6 w-6 mx-auto text-muted-foreground" />
            <div className="text-sm font-medium">No staff enrollments yet</div>
            <div className="text-sm text-muted-foreground">Enroll a staff member to create them on every door device.</div>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {visible.map(r => (
            <Card key={r.id} className={NEEDS_ACTION.has(r.stage) ? "border-amber-200" : ""}>
              <CardContent className="p-4 flex items-center justify-between gap-4 flex-wrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Link
                      href={`/admin/staff-enrollment/${r.id}`}
                      className="font-medium hover:underline"
                      onClick={() => pushTrailEntry({ href: `/admin/staff-enrollment/${r.id}`, label: r.employee.full_name })}
                    >
                      {r.employee.full_name}
                    </Link>
                    <Badge className={`${STAGE_STYLE[r.stage]} border text-xs`}>{r.stage_label}</Badge>
                    {r.employee.crm_linked && <Badge className="bg-blue-50 text-blue-700 border-blue-200 border text-xs">CRM linked</Badge>}
                    {r.employee.cosec_ref_id && <span className="text-xs text-muted-foreground font-mono">#{r.employee.cosec_ref_id}</span>}
                  </div>
                  <div className="text-sm text-muted-foreground mt-0.5">
                    {[r.employee.designation, r.employee.department, r.employee.location_name].filter(Boolean).join(" · ") || "No details"}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    Devices {r.targets_done} of {r.targets_total}
                    {r.targets_failed > 0 && <span className="text-red-700"> · {r.targets_failed} failing, retrying</span>}
                    {" · "}Saved {formatDate(r.created_at)}{r.created_by_name ? ` by ${r.created_by_name}` : ""}
                  </div>
                </div>
                <Button size="sm" variant={NEEDS_ACTION.has(r.stage) ? "default" : "outline"} asChild>
                  <Link
                    href={`/admin/staff-enrollment/${r.id}`}
                    onClick={() => pushTrailEntry({ href: `/admin/staff-enrollment/${r.id}`, label: r.employee.full_name })}
                  >
                    Open
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

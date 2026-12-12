"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, Pencil, Printer, Server, MapPin, Calendar,
  AlertTriangle, Wrench, CheckCircle2, Clock, ExternalLink,
  Upload, FileText, Trash2, Loader2, X, Plus,
  Phone, Mail, MessageCircle, TrendingUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn, formatDate, formatCurrency } from "@/lib/utils";
import { PRIORITY_STYLES, STATUS_STYLES, timeAgo } from "@/lib/facility-ui";
import { FacilityAssetFormDialog } from "@/components/facility/asset-form-dialog";
import { AssetCredentialsCard } from "@/components/facility/asset-credentials-card";
import { AssetEventDialog, type OpenIssue } from "@/components/facility/asset-event-dialog";
import { AmcLifecycleStrip } from "@/components/procurement/amc-lifecycle-strip";
import { AmcEventDialog } from "@/components/procurement/amc-event-dialog";
import { computeAmcLifecycle } from "@/lib/amc-lifecycle";
import { BILLING_CYCLE_LABELS, type ServicePoBillingCycle } from "@/lib/constants";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { pushTrailEntry } from "@/lib/nav-trail";
import type { FacilityAsset, FacilityIssue, FacilityAssetEvent, FacilityAssetEventType, FacilityLifecycleStage, CategoryCustomField, AmcStatus, AssetDocument, AssetDocumentTier } from "@/types";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";

const EVENT_TYPE_LABEL: Record<FacilityAssetEventType, string> = {
  maintenance: "Maintenance done",
  inspection: "Inspection",
  fault_observed: "Fault observed",
  part_replaced: "Part replaced",
  cleaning: "Cleaning",
  installation: "Installation",
  relocation: "Relocation",
  other: "Other",
};

const EVENT_TYPE_EMOJI: Record<FacilityAssetEventType, string> = {
  maintenance: "🔧",
  inspection: "🔍",
  fault_observed: "⚠️",
  part_replaced: "🔄",
  cleaning: "🧹",
  installation: "📦",
  relocation: "📍",
  other: "📝",
};

type AssetWithHistory = FacilityAsset & { issue_history: FacilityIssue[] };

type Tab = "details" | "amc" | "documents";

const LIFECYCLE_LABELS: Record<FacilityLifecycleStage, { label: string; color: string }> = {
  procured: { label: "Procured", color: "bg-blue-50 text-blue-700 ring-blue-200" },
  installed: { label: "Installed", color: "bg-indigo-50 text-indigo-700 ring-indigo-200" },
  testing_commissioning: { label: "T&C", color: "bg-purple-50 text-purple-700 ring-purple-200" },
  operational: { label: "Operational", color: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  under_amc: { label: "Under AMC", color: "bg-teal-50 text-teal-700 ring-teal-200" },
  decommissioned: { label: "Decommissioned", color: "bg-slate-100 text-slate-600 ring-slate-200" },
};

const AMC_STATUS_CHIP: Record<AmcStatus, string> = {
  inactive: "bg-gray-100 text-gray-600",
  active: "bg-green-100 text-green-700",
  expiring: "bg-amber-100 text-amber-700",
  exhausted: "bg-red-100 text-red-700",
  expired: "bg-red-100 text-red-600",
  terminated: "bg-rose-100 text-rose-700",
};

const AMC_EVENT_TYPE_LABEL: Record<string, string> = {
  breakdown: "Breakdown",
  preventive: "Preventive",
  remote_support: "Remote",
  annual_service: "Annual Service",
};

interface AmcContract {
  id: string;
  po_number: string;
  amc_status: AmcStatus;
  amc_start_date: string | null;
  amc_end_date: string | null;
  amc_visits_covered: number | null;
  amc_visits_used: number;
  amc_contact_name: string | null;
  amc_helpline_number: string | null;
  amc_contact_email: string | null;
  amc_escalation_name: string | null;
  amc_escalation_phone: string | null;
  amc_escalation2_name: string | null;
  amc_escalation2_phone: string | null;
  amc_scope_covered: string | null;
  amc_scope_exclusions: string | null;
  amc_terminated_at: string | null;
  amc_termination_reason: string | null;
  terminator: { id: string; full_name: string } | null;
  total_ordered_amount: number;
  created_at: string;
  status: string; // PO status — needed to gate "Log Breakdown Visit"
  billing_cycle: ServicePoBillingCycle | null;
  cycle_count: number | null;
  unit_cost_per_cycle: number | null;
  procurement_vendors: { id: string; name: string } | null;
}

interface ServiceReport {
  id: string;
  po_id: string;
  po_number: string | null;
  cycle_number: number;
  period_from: string | null;
  period_to: string | null;
  service_date?: string | null;
  report_file_url: string | null;
  notes: string | null;
  created_at: string;
  recorder?: { id: string; full_name?: string } | null;
}

interface AmcEvent {
  id: string;
  po_id: string;
  event_number: number;
  event_type: string;
  event_date: string;
  technician_name: string | null;
  issue_description: string;
  resolution_notes: string | null;
  next_scheduled_date: string | null;
  report_file_url: string | null;
  created_at: string;
  confirmed_at: string | null;
  confirmed_by: string | null;
  vendor_notes: string | null;
  vendor_submitted_at: string | null;
  logger: { id: string; full_name: string } | null;
  confirmer: { id: string; full_name: string } | null;
  checklist: { id: string; checked: boolean }[] | null;
}

export default function AssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [asset, setAsset] = useState<AssetWithHistory | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("details");
  const [presetInvoice, setPresetInvoice] = useState(false);
  const [amcContracts, setAmcContracts] = useState<AmcContract[]>([]);
  const [amcEvents, setAmcEvents] = useState<AmcEvent[]>([]);
  const [serviceReports, setServiceReports] = useState<ServiceReport[]>([]);
  const [amcLoaded, setAmcLoaded] = useState(false);

  // Breakdown dialog state — opens the same AmcEventDialog used on the PO page
  // but pre-filled with this asset and the picked contract
  const [breakdownDialogOpen, setBreakdownDialogOpen] = useState(false);
  const [breakdownPoId, setBreakdownPoId] = useState<string | null>(null);
  const [breakdownEventNumber, setBreakdownEventNumber] = useState(1);
  const [breakdownVisitsCovered, setBreakdownVisitsCovered] = useState<number | null>(null);
  const [breakdownVisitsUsed, setBreakdownVisitsUsed] = useState(0);
  const [docs, setDocs] = useState<AssetDocument[]>([]);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [userRole, setUserRole] = useState<string>("");
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [events, setEvents] = useState<FacilityAssetEvent[]>([]);
  const [eventsLoaded, setEventsLoaded] = useState(false);

  const fetchData = async () => {
    const res = await fetch(`/api/facility/assets/${id}`);
    const json = await res.json();
    if (res.ok) setAsset(json.data);
  };

  // All three fetchers wrap in try/finally so the *Loaded flag always flips,
  // even on a network blip or JSON parse error. Otherwise the tab gets stuck
  // on "Loading…" forever with no way to retry except a full page reload.
  const fetchAmc = async () => {
    try {
      const res = await fetch(`/api/facility/assets/${id}/amc`);
      const json = await res.json();
      if (res.ok) {
        setAmcContracts(json.contracts || []);
        setAmcEvents(json.events || []);
        setServiceReports(json.service_reports || []);
      }
    } catch (e) {
      console.error("Failed to load AMC data for asset", id, e);
    } finally {
      setAmcLoaded(true);
    }
  };

  const fetchDocs = async () => {
    try {
      const res = await fetch(`/api/facility/assets/${id}/documents`);
      const json = await res.json();
      if (res.ok) setDocs(json.data || []);
    } catch (e) {
      console.error("Failed to load documents for asset", id, e);
    } finally {
      setDocsLoaded(true);
    }
  };

  const fetchEvents = async () => {
    try {
      const res = await fetch(`/api/facility/assets/${id}/events`);
      const json = await res.json();
      if (res.ok) setEvents(json.data || []);
    } catch (e) {
      console.error("Failed to load events for asset", id, e);
    } finally {
      setEventsLoaded(true);
    }
  };

  useEffect(() => {
    fetchData();
    fetchEvents();
    fetch("/api/me").then(r => r.json()).then(j => setUserRole(j.role || ""));
    /* eslint-disable-next-line */
  }, [id]);
  useEffect(() => { if (tab === "amc" && !amcLoaded) fetchAmc(); /* eslint-disable-next-line */ }, [tab]);
  useEffect(() => { if (tab === "documents" && !docsLoaded) fetchDocs(); /* eslint-disable-next-line */ }, [tab]);
  // The "Invoice missing" chip on the asset list lands straight on the upload form.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("upload_invoice") === "1") {
      setTab("documents");
      setPresetInvoice(true);
    }
  }, []);

  if (!asset) {
    return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  }

  const openCount = asset.issue_history.filter((i) =>
    ["new", "acknowledged", "in_progress", "reopened"].includes(i.status)
  ).length;

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-4">
      <PageBreadcrumb
        current={{ label: asset.name }}
        fallbackParent={{ href: "/facility/assets", label: "Assets" }}
      />
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2 min-w-0">
          <Button variant="ghost" size="icon" className="shrink-0" onClick={() => router.back()}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <code className="text-xs font-mono">{asset.asset_code}</code>
              <span className={cn(
                "text-[10px] px-1.5 py-0.5 rounded-full ring-1",
                asset.status === "active" && "bg-emerald-50 text-emerald-700 ring-emerald-200",
                asset.status === "maintenance" && "bg-amber-50 text-amber-700 ring-amber-200",
                asset.status === "retired" && "bg-slate-100 text-slate-600 ring-slate-200",
              )}>{asset.status}</span>
              {asset.lifecycle_stage && (
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full ring-1",
                  LIFECYCLE_LABELS[asset.lifecycle_stage]?.color || "bg-slate-50 text-slate-600 ring-slate-200",
                )}>{LIFECYCLE_LABELS[asset.lifecycle_stage]?.label || asset.lifecycle_stage}</span>
              )}
            </div>
            <h1 className="text-base md:text-lg font-semibold mt-0.5">{asset.name}</h1>
          </div>
        </div>
        <div className="flex items-center gap-2 pl-10 sm:pl-0 sm:ml-auto shrink-0">
          <Button size="sm" onClick={() => setEventDialogOpen(true)}>
            <Plus className="h-4 w-4 mr-1" /> Log Event
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              pushTrailEntry({ href: `/facility/assets/${id}/print`, label: "Print" });
              window.open(`/facility/assets/${id}/print`, "_blank");
            }}
          >
            <Printer className="h-4 w-4 mr-1" /> Print QR
          </Button>
          <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
            <Pencil className="h-4 w-4 mr-1" /> Edit
          </Button>
        </div>
      </div>

      {/* Attention notes banner */}
      {asset.attention_notes && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs font-semibold text-amber-800 uppercase tracking-wide mb-0.5">Attention — check on every visit</p>
            <p className="text-sm text-amber-900">{asset.attention_notes}</p>
          </div>
        </div>
      )}

      {/* An AMC reads these details; the same gaps are flagged on the contract, so the fix is offered here. */}
      {(() => {
        const live = amcContracts.filter((c) => c.amc_status !== "expired");
        const missing = [
          !asset.name?.trim() ? "name" : null,
          !asset.serial_number?.trim() ? "serial number" : null,
          !asset.location_id ? "location" : null,
        ].filter((m): m is string => !!m);
        if (live.length === 0 || missing.length === 0) return null;
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <span>
              <strong>Missing for its AMC: {missing.join(", ")}.</strong>{" "}
              Covered by {live.map((c) => c.po_number).join(", ")}. This flag goes once the details are saved.
            </span>
            <button type="button" className="font-medium underline" onClick={() => setEditOpen(true)}>
              Edit details
            </button>
          </div>
        );
      })()}
      {/* Tabs */}
      {asset.invoice_missing && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>
            <strong>Purchase invoice not uploaded.</strong> Upload it so the details entered here can be checked against it.
            This flag stays until an invoice is attached.
          </span>
          <button
            type="button"
            className="font-medium underline"
            onClick={() => { setTab("documents"); setPresetInvoice(true); }}
          >
            Upload invoice
          </button>
        </div>
      )}
      <div className="flex gap-1 border-b">
        {([
          { key: "details" as Tab, label: "Details & Issues" },
          { key: "amc" as Tab, label: "AMC" },
          { key: "documents" as Tab, label: "Documents" },
        ]).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors",
              tab === t.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── DETAILS TAB ──────────────────────────────────────────────── */}
      {tab === "details" && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2 rounded-lg border bg-card p-4 space-y-3">
              <div className="text-xs uppercase tracking-wide text-muted-foreground">Details</div>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <Field label="Category" value={asset.category?.name ?? "—"} icon={<Server className="h-3.5 w-3.5" />} />
                <Field label="Location" value={asset.location?.name ?? "—"} icon={<MapPin className="h-3.5 w-3.5" />} />
                {asset.floor?.name && <Field label="Floor" value={asset.floor.name} />}
                {asset.space_unit?.name && <Field label="Space unit" value={`${asset.space_unit.code} · ${asset.space_unit.name}`} />}
                {asset.make && <Field label="Make" value={asset.make} />}
                {asset.model && <Field label="Model" value={asset.model} />}
                {asset.serial_number && <Field label="Serial" value={asset.serial_number} mono />}
                {asset.mac_address && <Field label="MAC" value={asset.mac_address} mono />}
                {asset.ip_address && <Field label="IP" value={asset.ip_address} mono />}
                {asset.vendor && <Field label="Vendor" value={asset.vendor} />}
                {asset.purchase_date && <Field label="Purchased" value={asset.purchase_date} icon={<Calendar className="h-3.5 w-3.5" />} />}
                {asset.warranty_expiry && <Field label="Warranty" value={asset.warranty_expiry} icon={<Calendar className="h-3.5 w-3.5" />} />}
                {asset.installation_date && <Field label="Installed" value={asset.installation_date} icon={<Calendar className="h-3.5 w-3.5" />} />}
              </div>
              {asset.custom_field_values && Object.keys(asset.custom_field_values).length > 0 && (
                <div className="pt-2 border-t space-y-1">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1">{asset.category?.name} details</div>
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    {((asset.category?.custom_field_schema as CategoryCustomField[] | undefined) || []).map((f) => {
                      const val = asset.custom_field_values?.[f.key];
                      if (val === undefined || val === null || val === "") return null;
                      return <Field key={f.key} label={f.label} value={String(val)} />;
                    })}
                  </div>
                </div>
              )}
              {(asset.location_notes || asset.notes) && (
                <div className="pt-2 border-t space-y-1">
                  {asset.location_notes && <div className="text-xs"><span className="text-muted-foreground">Location notes:</span> {asset.location_notes}</div>}
                  {asset.notes && <div className="text-xs"><span className="text-muted-foreground">Notes:</span> {asset.notes}</div>}
                </div>
              )}
            </div>

            <aside className="rounded-lg border bg-card p-4 space-y-2">
              <div className="text-xs uppercase tracking-wide text-muted-foreground">Stats</div>
              <Stat label="Open issues" value={openCount} highlight={openCount > 0} />
              <Stat label="Total issues" value={asset.issue_history.length} />
              {asset.issue_history.length > 0 && (
                <Stat label="Last reported" value={timeAgo(asset.issue_history[0].created_at)} />
              )}
            </aside>
          </div>

          <AssetCredentialsCard assetId={id} userRole={userRole} />

          <section className="rounded-lg border bg-card p-4 space-y-2">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">Issue history</div>
            {asset.issue_history.length === 0 ? (
              <p className="text-sm text-muted-foreground italic py-3">No issues reported against this asset yet.</p>
            ) : (
              <div className="space-y-1.5">
                {asset.issue_history.map((i) => (
                  <Link
                    key={i.id}
                    href={`/facility/issues/${i.id}`}
                    className="flex items-center gap-2 p-2 rounded-md hover:bg-muted/40 text-sm"
                    onClick={() => pushTrailEntry({ href: `/facility/issues/${i.id}`, label: i.title })}
                  >
                    <span className={cn("h-2 w-2 rounded-full shrink-0", PRIORITY_STYLES[i.priority].dot)} />
                    <code className="text-[11px] font-mono text-muted-foreground">{i.issue_number}</code>
                    <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full ring-1", STATUS_STYLES[i.status].chip)}>
                      {STATUS_STYLES[i.status].label}
                    </span>
                    <span className="truncate flex-1">{i.title}</span>
                    {i.sla_breached && <AlertTriangle className="h-3 w-3 text-red-500 shrink-0" />}
                    <span className="text-xs text-muted-foreground shrink-0">{timeAgo(i.created_at)}</span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-lg border bg-card p-4 space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-xs uppercase tracking-wide text-muted-foreground">Event log</div>
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setEventDialogOpen(true)}>
                <Plus className="h-3 w-3 mr-1" /> Log
              </Button>
            </div>
            {!eventsLoaded ? (
              <p className="text-sm text-muted-foreground py-3">Loading…</p>
            ) : events.length === 0 ? (
              <p className="text-sm text-muted-foreground italic py-3">No events logged yet. Use &ldquo;Log Event&rdquo; to record maintenance, inspections, or observations.</p>
            ) : (
              <div className="space-y-1.5">
                {events.map((ev) => (
                  <div key={ev.id} className="flex items-start gap-2 p-2 rounded-md hover:bg-muted/40 text-sm">
                    <span className="text-base shrink-0 leading-none mt-0.5">{EVENT_TYPE_EMOJI[ev.event_type as FacilityAssetEventType] || "📝"}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-xs">{EVENT_TYPE_LABEL[ev.event_type as FacilityAssetEventType] || ev.event_type}</span>
                        <span className="text-xs text-muted-foreground">{timeAgo(ev.created_at)}</span>
                        {ev.logger && <span className="text-xs text-muted-foreground">· {ev.logger.full_name}</span>}
                      </div>
                      {ev.issue && (() => {
                        const issue = ev.issue;
                        return (
                          <Link
                            href={`/facility/issues/${issue.id}`}
                            className="inline-flex items-center gap-1 text-[11px] text-[#015E65] hover:underline mt-0.5"
                            onClick={() => pushTrailEntry({ href: `/facility/issues/${issue.id}`, label: issue.title })}
                          >
                            <code className="font-mono">{issue.issue_number}</code>
                            <span className="truncate max-w-[180px]">{issue.title}</span>
                          </Link>
                        );
                      })()}
                      {ev.note && <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{ev.note}</p>}
                      {ev.photo_urls?.length > 0 && (
                        <div className="flex gap-1.5 mt-1">
                          {ev.photo_urls.map((url, i) => (
                            <a key={i} href={url} target="_blank" rel="noopener noreferrer" className="block h-10 w-10 rounded border overflow-hidden hover:ring-2 ring-primary/30">
                              <img src={url} alt="" className="h-full w-full object-cover" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* ── AMC TAB ──────────────────────────────────────────────────── */}
      {tab === "amc" && (
        <>
          {!amcLoaded ? (
            <div className="py-12 text-center text-sm text-muted-foreground">Loading AMC data…</div>
          ) : (() => {
            // Split + sort contracts so we can interleave the Service & Breakdown
            // History between the live contracts and the dimmed past/pending ones.
            const priority: Record<string, number> = {
              active: 0, expiring: 1, inactive: 2, exhausted: 3, expired: 4,
            };
            const sortedContracts = [...amcContracts].sort((a, b) => {
              const aLc = computeAmcLifecycle({
                amc_start_date: a.amc_start_date,
                amc_end_date: a.amc_end_date,
                amc_visits_covered: a.amc_visits_covered,
                amc_visits_used: a.amc_visits_used,
                amc_terminated_at: a.amc_terminated_at,
              });
              const bLc = computeAmcLifecycle({
                amc_start_date: b.amc_start_date,
                amc_end_date: b.amc_end_date,
                amc_visits_covered: b.amc_visits_covered,
                amc_visits_used: b.amc_visits_used,
                amc_terminated_at: b.amc_terminated_at,
              });
              const pa = priority[aLc.status] ?? 99;
              const pb = priority[bLc.status] ?? 99;
              if (pa !== pb) return pa - pb;
              const aDate = a.amc_start_date ? new Date(a.amc_start_date).getTime() : 0;
              const bDate = b.amc_start_date ? new Date(b.amc_start_date).getTime() : 0;
              return bDate - aDate;
            });
            const isLive = (c: AmcContract) => {
              const lc = computeAmcLifecycle({
                amc_start_date: c.amc_start_date,
                amc_end_date: c.amc_end_date,
                amc_visits_covered: c.amc_visits_covered,
                amc_visits_used: c.amc_visits_used,
                amc_terminated_at: c.amc_terminated_at,
              });
              return lc.status === "active" || lc.status === "expiring";
            };
            const liveContracts = sortedContracts.filter(isLive);
            const dimmedContracts = sortedContracts.filter((c) => !isLive(c));
            return (
            <>
              {/* Asset Memory — narrative summary that builds up as data accumulates */}
              <AssetMemoryCard
                assetName={asset.name}
                assetCode={asset.asset_code}
                createdAt={asset.created_at}
                purchaseDate={asset.purchase_date}
                installationDate={asset.installation_date}
                attentionNotes={asset.attention_notes}
                contracts={amcContracts}
                events={amcEvents}
                serviceReports={serviceReports}
                issues={asset.issue_history}
              />

              {/* Performance summary — derived from events + reports */}
              {(amcContracts.length > 0 || amcEvents.length > 0 || serviceReports.length > 0) && (() => {
                const now = new Date();
                const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate());
                const last6moBreakdowns = amcEvents.filter((e) =>
                  e.event_type === "breakdown" && new Date(e.event_date) >= sixMonthsAgo
                ).length;
                const last6moPreventive = amcEvents.filter((e) =>
                  (e.event_type === "preventive" || e.event_type === "annual_service") &&
                  new Date(e.event_date) >= sixMonthsAgo
                ).length;
                // Last service of any kind
                const allServiceDates: string[] = [
                  ...amcEvents.map((e) => e.event_date),
                  ...serviceReports.map((r) => r.service_date || r.period_to || r.created_at).filter((d): d is string => !!d),
                ].sort((a, b) => new Date(b).getTime() - new Date(a).getTime());
                const lastServiceDate = allServiceDates[0] ?? null;
                // Next scheduled — earliest future next_scheduled_date across events
                const upcomingDates = amcEvents
                  .map((e) => e.next_scheduled_date)
                  .filter((d): d is string => !!d && new Date(d) >= now)
                  .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
                const nextScheduled = upcomingDates[0] ?? null;
                // MTTR (mean time to resolution) — average days from event_date to confirmed_at
                const resolvedDurations = amcEvents
                  .filter((e) => e.confirmed_at)
                  .map((e) => {
                    const start = new Date(e.event_date).getTime();
                    const end = new Date(e.confirmed_at!).getTime();
                    return Math.max(0, (end - start) / (1000 * 60 * 60 * 24));
                  });
                const mttrDays = resolvedDurations.length > 0
                  ? resolvedDurations.reduce((s, d) => s + d, 0) / resolvedDurations.length
                  : null;

                return (
                  <section className="rounded-lg border bg-gradient-to-br from-slate-50 to-blue-50/30 p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="h-4 w-4 text-blue-600" />
                      <div className="text-xs uppercase tracking-wide font-semibold text-blue-900">Performance Summary</div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <div className="text-xs text-muted-foreground">Breakdowns (6mo)</div>
                        <div className={cn(
                          "text-lg font-bold",
                          last6moBreakdowns === 0 ? "text-emerald-700" :
                          last6moBreakdowns <= 2 ? "text-amber-700" : "text-rose-700"
                        )}>
                          {last6moBreakdowns}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">Periodic Services (6mo)</div>
                        <div className="text-lg font-bold text-blue-700">{last6moPreventive + serviceReports.filter(r => (r.service_date || r.period_to) && new Date((r.service_date || r.period_to)!) >= sixMonthsAgo).length}</div>
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">Last Service</div>
                        <div className="text-sm font-semibold">
                          {lastServiceDate ? (
                            <>
                              {formatDate(lastServiceDate)}
                              <div className="text-[10px] font-normal text-muted-foreground">{timeAgo(lastServiceDate)}</div>
                            </>
                          ) : "—"}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-muted-foreground">{nextScheduled ? "Next Scheduled" : "MTTR"}</div>
                        <div className="text-sm font-semibold">
                          {nextScheduled
                            ? formatDate(nextScheduled)
                            : mttrDays !== null
                              ? `${mttrDays.toFixed(1)} ${mttrDays === 1 ? "day" : "days"}`
                              : "—"}
                          {nextScheduled && (
                            <div className="text-[10px] font-normal text-muted-foreground">in {Math.ceil((new Date(nextScheduled).getTime() - now.getTime()) / (1000 * 60 * 60 * 24))} days</div>
                          )}
                        </div>
                      </div>
                    </div>
                  </section>
                );
              })()}

              {/* Contracts */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">AMC Contracts</div>
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/procurement/requests/new?department=amc&asset_id=${asset.id}`}>Set up AMC</Link>
                  </Button>
                </div>
                {amcContracts.length === 0 ? (
                  <div className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">
                    <Wrench className="h-6 w-6 mx-auto mb-2 opacity-30" />
                    <p>No AMC contract linked to this asset yet.</p>
                    <p className="text-xs mt-1">Use &quot;Set up AMC&quot; above to start a request with this asset already picked.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {liveContracts.map((c) => {
                      const lc = computeAmcLifecycle({
                        amc_start_date: c.amc_start_date,
                        amc_end_date: c.amc_end_date,
                        amc_visits_covered: c.amc_visits_covered,
                        amc_visits_used: c.amc_visits_used,
                        amc_terminated_at: c.amc_terminated_at,
                      });
                      const canLogBreakdown = c.status === "ordered" && (lc.status === "active" || lc.status === "expiring");
                      const isDimmed = false; // live contracts are never dimmed
                      return (
                      <div
                        key={c.id}
                        className={cn(
                          "rounded-lg border p-4 space-y-3 transition-opacity",
                          isDimmed ? "bg-muted/40 opacity-70 hover:opacity-100" : "bg-card",
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <code className="text-xs font-mono">{c.po_number}</code>
                              <span className={cn("text-[10px] px-2 py-0.5 rounded-full font-medium border", lc.badgeClass)}>
                                {lc.label}
                              </span>
                            </div>
                            <div className="text-sm">{c.procurement_vendors?.name || "—"}</div>
                            <div className="text-xs text-muted-foreground">
                              {c.amc_start_date && <>{formatDate(c.amc_start_date)} — {c.amc_end_date ? formatDate(c.amc_end_date) : "Open"}</>}
                              {c.billing_cycle && (
                                <>
                                  {" · "}{BILLING_CYCLE_LABELS[c.billing_cycle]}
                                  {c.cycle_count && c.cycle_count > 1 && ` (${c.cycle_count} cycles${c.unit_cost_per_cycle ? ` of ${formatCurrency(c.unit_cost_per_cycle)}` : ""})`}
                                </>
                              )}
                            </div>
                            {(c.amc_scope_covered || c.amc_scope_exclusions) && (
                              <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                {c.amc_scope_covered && (
                                  <div><span className="font-medium text-emerald-700">✓ Covered:</span> <span className="text-muted-foreground">{c.amc_scope_covered}</span></div>
                                )}
                                {c.amc_scope_exclusions && (
                                  <div><span className="font-medium text-red-600">✗ Exclusions:</span> <span className="text-muted-foreground">{c.amc_scope_exclusions}</span></div>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="text-right shrink-0 space-y-1">
                            {c.total_ordered_amount != null && <div className="text-sm font-semibold">{formatCurrency(c.total_ordered_amount)}</div>}
                            <div className="text-xs text-muted-foreground">
                              {c.amc_visits_used}{c.amc_visits_covered ? ` / ${c.amc_visits_covered}` : ""} preventive visits
                            </div>
                            {c.total_ordered_amount != null && (
                              <Link
                                href={`/procurement/orders/${c.id}`}
                                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                                onClick={() => pushTrailEntry({ href: `/procurement/orders/${c.id}`, label: c.po_number })}
                              >
                                View PO <ExternalLink className="h-3 w-3" />
                              </Link>
                            )}
                          </div>
                        </div>

                        {/* Lifecycle strip */}
                        <div className="pt-2 border-t border-dashed">
                          <AmcLifecycleStrip
                            createdAt={c.created_at}
                            amcStartDate={c.amc_start_date}
                            amcEndDate={c.amc_end_date}
                            amcVisitsCovered={c.amc_visits_covered}
                            amcVisitsUsed={c.amc_visits_used}
                            amcTerminatedAt={c.amc_terminated_at}
                          />
                        </div>

                        {/* Vendor service contacts — tap-to-call/email/WhatsApp */}
                        {(c.amc_contact_name || c.amc_helpline_number || c.amc_escalation_name || c.amc_escalation2_name) && (
                          <div className="pt-3 border-t border-dashed space-y-2">
                            <div className="flex items-center justify-between">
                              <p className="text-xs font-semibold text-muted-foreground">Vendor Service Contacts</p>
                              <p className="text-[10px] text-muted-foreground">L1 primary · L2 / L3 escalation</p>
                            </div>
                            <div className="space-y-1.5">
                              <AmcContactRow
                                level="L1"
                                name={c.amc_contact_name}
                                phone={c.amc_helpline_number}
                                email={c.amc_contact_email}
                                assetName={asset.name}
                              />
                              {(c.amc_escalation_name || c.amc_escalation_phone) && (
                                <AmcContactRow
                                  level="L2"
                                  name={c.amc_escalation_name}
                                  phone={c.amc_escalation_phone}
                                  email={null}
                                  assetName={asset.name}
                                />
                              )}
                              {(c.amc_escalation2_name || c.amc_escalation2_phone) && (
                                <AmcContactRow
                                  level="L3"
                                  name={c.amc_escalation2_name}
                                  phone={c.amc_escalation2_phone}
                                  email={null}
                                  assetName={asset.name}
                                />
                              )}
                            </div>
                          </div>
                        )}

                        {/* Log Breakdown Visit CTA — only when contract is active + PO is ordered */}
                        {canLogBreakdown && (
                          <div className="pt-3 border-t border-dashed">
                            <Button
                              size="sm"
                              className="w-full bg-blue-600 hover:bg-blue-700"
                              onClick={() => {
                                setBreakdownPoId(c.id);
                                setBreakdownEventNumber((amcEvents.filter(e => e.po_id === c.id).length) + 1);
                                setBreakdownVisitsCovered(c.amc_visits_covered);
                                setBreakdownVisitsUsed(c.amc_visits_used);
                                setBreakdownDialogOpen(true);
                              }}
                            >
                              <Wrench className="h-4 w-4 mr-1.5" />
                              Log Breakdown Visit
                            </Button>
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Service & Breakdown History — unified memory of everything that's happened on this asset */}
              {(() => {
                const breakdownCount = amcEvents.filter(e => e.event_type === "breakdown").length;
                const preventiveCount = amcEvents.filter(e => e.event_type === "preventive" || e.event_type === "annual_service" || e.event_type === "remote_support").length;
                const total = amcEvents.length + serviceReports.length;
                return (
              <section className="space-y-3">
                <div className="flex items-baseline justify-between flex-wrap gap-2">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">
                    Service &amp; Breakdown History
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {total} total
                    {breakdownCount > 0 && <> · <span className="text-red-700 font-medium">{breakdownCount} breakdown{breakdownCount === 1 ? "" : "s"}</span></>}
                    {preventiveCount > 0 && <> · <span className="text-blue-700 font-medium">{preventiveCount} preventive</span></>}
                    {serviceReports.length > 0 && <> · <span className="text-emerald-700 font-medium">{serviceReports.length} periodic report{serviceReports.length === 1 ? "" : "s"}</span></>}
                  </div>
                </div>

                {/* Periodic service reports (cycle-based) */}
                {serviceReports.length > 0 && (
                  <div className="space-y-2">
                    {serviceReports.map((r) => (
                      <div key={r.id} className="rounded-lg border bg-card p-3 space-y-1">
                        <div className="flex items-center gap-2 text-sm">
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full font-medium bg-emerald-100 text-emerald-700">
                            Periodic Service
                          </span>
                          <span className="font-medium">Cycle #{r.cycle_number}</span>
                          {r.po_number && <code className="text-[10px] font-mono text-muted-foreground">{r.po_number}</code>}
                          <span className="text-xs text-muted-foreground ml-auto flex items-center gap-1">
                            <Calendar className="h-3 w-3" />
                            {r.service_date
                              ? `Serviced ${formatDate(r.service_date)}`
                              : r.period_from && r.period_to
                                ? `${formatDate(r.period_from)} — ${formatDate(r.period_to)}`
                                : formatDate(r.created_at)}
                          </span>
                        </div>
                        {r.notes && <p className="text-sm">{r.notes}</p>}
                        <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                          {r.recorder?.full_name && <span>Logged by: {r.recorder.full_name}</span>}
                          {r.report_file_url && (
                            <a href={r.report_file_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                              View report
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Ad-hoc events (breakdown, preventive, annual, remote) */}
                {amcEvents.length === 0 && serviceReports.length === 0 ? (
                  <p className="text-sm text-muted-foreground italic py-3">No service or breakdown history yet for this asset.</p>
                ) : amcEvents.length === 0 ? null : (
                  <div className="space-y-2">
                    {amcEvents.map((e) => (
                      <div key={e.id} className="rounded-lg border bg-card p-3 space-y-1.5">
                        <div className="flex items-center gap-2 text-sm">
                          <span className={cn(
                            "text-[10px] px-1.5 py-0.5 rounded-full font-medium",
                            e.event_type === "breakdown" ? "bg-red-100 text-red-700" :
                            e.event_type === "preventive" ? "bg-blue-100 text-blue-700" :
                            "bg-gray-100 text-gray-700",
                          )}>
                            {AMC_EVENT_TYPE_LABEL[e.event_type] || e.event_type}
                          </span>
                          <span className="font-medium">#{e.event_number}</span>
                          <span className="text-xs text-muted-foreground ml-auto flex items-center gap-1">
                            <Calendar className="h-3 w-3" />
                            {formatDate(e.event_date)}
                          </span>
                        </div>
                        <p className="text-sm">{e.issue_description}</p>
                        {e.resolution_notes && (
                          <div className="text-xs text-muted-foreground">
                            <span className="font-medium text-foreground">Resolution:</span> {e.resolution_notes}
                          </div>
                        )}
                        <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                          {e.technician_name && <span>Tech: {e.technician_name}</span>}
                          {e.logger && <span>Logged by: {e.logger.full_name}</span>}
                          {e.checklist && e.checklist.length > 0 && (() => {
                            const done = e.checklist.filter(c => c.checked).length;
                            const total = e.checklist.length;
                            return (
                              <span className={cn("flex items-center gap-1", done === total ? "text-emerald-600" : "")}>
                                <CheckCircle2 className="h-3 w-3" />
                                {done}/{total} checks
                              </span>
                            );
                          })()}
                          {e.confirmed_at ? (
                            <span className="flex items-center gap-1 text-emerald-600">
                              <CheckCircle2 className="h-3 w-3" />
                              Confirmed{e.confirmer ? ` by ${e.confirmer.full_name}` : ""}
                            </span>
                          ) : (
                            <span className="text-amber-600">Unconfirmed</span>
                          )}
                          {e.next_scheduled_date && (
                            <span className="flex items-center gap-1">
                              <Clock className="h-3 w-3" /> Next: {formatDate(e.next_scheduled_date)}
                            </span>
                          )}
                          {e.report_file_url && (
                            <a href={e.report_file_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                              View report
                            </a>
                          )}
                          {e.vendor_submitted_at && (
                            <span className="flex items-center gap-1 text-purple-600">
                              <FileText className="h-3 w-3" />
                              Vendor reported
                            </span>
                          )}
                        </div>
                        {e.vendor_notes && (
                          <div className="text-xs text-purple-700 bg-purple-50 rounded px-2 py-1.5">
                            <span className="font-medium">Vendor notes:</span> {e.vendor_notes}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
                );
              })()}

              {/* Dimmed contracts — pending activation, exhausted, expired — at the bottom */}
              {dimmedContracts.length > 0 && (
                <section className="space-y-3">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">Past / Pending Contracts</div>
                  <div className="space-y-2">
                    {dimmedContracts.map((c) => {
                      const lc = computeAmcLifecycle({
                        amc_start_date: c.amc_start_date,
                        amc_end_date: c.amc_end_date,
                        amc_visits_covered: c.amc_visits_covered,
                        amc_visits_used: c.amc_visits_used,
                        amc_terminated_at: c.amc_terminated_at,
                      });
                      return (
                      <div
                        key={c.id}
                        className="rounded-lg border p-4 space-y-3 transition-opacity bg-muted/40 opacity-70 hover:opacity-100"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <code className="text-xs font-mono">{c.po_number}</code>
                              <span className={cn("text-[10px] px-2 py-0.5 rounded-full font-medium border", lc.badgeClass)}>
                                {lc.label}
                              </span>
                            </div>
                            <div className="text-sm">{c.procurement_vendors?.name || "—"}</div>
                            <div className="text-xs text-muted-foreground">
                              {c.amc_start_date && <>{formatDate(c.amc_start_date)} — {c.amc_end_date ? formatDate(c.amc_end_date) : "Open"}</>}
                              {c.billing_cycle && (
                                <>
                                  {" · "}{BILLING_CYCLE_LABELS[c.billing_cycle]}
                                  {c.cycle_count && c.cycle_count > 1 && ` (${c.cycle_count} cycles${c.unit_cost_per_cycle ? ` of ${formatCurrency(c.unit_cost_per_cycle)}` : ""})`}
                                </>
                              )}
                            </div>
                          </div>
                          <div className="text-right shrink-0 space-y-1">
                            {c.total_ordered_amount != null && <div className="text-sm font-semibold">{formatCurrency(c.total_ordered_amount)}</div>}
                            <div className="text-xs text-muted-foreground">
                              {c.amc_visits_used}{c.amc_visits_covered ? ` / ${c.amc_visits_covered}` : ""} preventive visits
                            </div>
                            {c.total_ordered_amount != null && (
                              <Link
                                href={`/procurement/orders/${c.id}`}
                                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                                onClick={() => pushTrailEntry({ href: `/procurement/orders/${c.id}`, label: c.po_number })}
                              >
                                View PO <ExternalLink className="h-3 w-3" />
                              </Link>
                            )}
                          </div>
                        </div>

                        {/* Lifecycle strip — explains the dimmed state */}
                        <div className="pt-2 border-t border-dashed">
                          <AmcLifecycleStrip
                            createdAt={c.created_at}
                            amcStartDate={c.amc_start_date}
                            amcEndDate={c.amc_end_date}
                            amcVisitsCovered={c.amc_visits_covered}
                            amcVisitsUsed={c.amc_visits_used}
                            amcTerminatedAt={c.amc_terminated_at}
                          />
                        </div>

                        {/* Termination context — only shows when this contract was terminated */}
                        {c.amc_terminated_at && (
                          <div className="pt-2 border-t border-dashed">
                            <div className="rounded-md border border-rose-200 bg-rose-50/70 px-3 py-2 space-y-1">
                              <p className="text-xs font-semibold text-rose-900">
                                Terminated {formatDate(c.amc_terminated_at)}
                                {c.terminator?.full_name ? ` by ${c.terminator.full_name}` : ""}
                              </p>
                              {c.amc_termination_reason && (
                                <p className="text-xs text-rose-800 italic">&ldquo;{c.amc_termination_reason}&rdquo;</p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
            );
          })()}
        </>
      )}

      {/* ── DOCUMENTS TAB ────────────────────────────────────────────── */}
      {tab === "documents" && (
        <DocumentsSection
          assetId={id}
          docs={docs}
          loaded={docsLoaded}
          userRole={userRole}
          presetInvoice={presetInvoice}
          onRefresh={() => { fetchDocs(); fetchData(); }}
        />
      )}

      <FacilityAssetFormDialog open={editOpen} onOpenChange={setEditOpen} asset={asset} onSuccess={() => fetchData()} />
      <AssetEventDialog
        open={eventDialogOpen}
        onOpenChange={setEventDialogOpen}
        assetId={asset.id}
        assetName={asset.name}
        assetCode={asset.asset_code}
        attentionNotes={asset.attention_notes}
        openIssues={asset.issue_history.filter((i): i is OpenIssue & FacilityIssue =>
          ["new", "acknowledged", "in_progress", "reopened"].includes(i.status)
        )}
        onCreated={() => { fetchEvents(); fetchData(); }}
      />

      {/* Log Breakdown Visit — opens against a specific AMC contract picked on the card */}
      {breakdownPoId && (
        <AmcEventDialog
          open={breakdownDialogOpen}
          onOpenChange={setBreakdownDialogOpen}
          poId={breakdownPoId}
          eventNumber={breakdownEventNumber}
          visitsCovered={breakdownVisitsCovered}
          visitsUsed={breakdownVisitsUsed}
          defaultAssetId={asset.id}
          onSuccess={() => { setAmcLoaded(false); fetchAmc(); }}
        />
      )}
    </div>
  );
}

/* ── Asset Memory — auto-generated narrative summary ──────────────────────── */

interface MemoryInput {
  assetName: string;
  assetCode: string;
  createdAt: string;
  purchaseDate?: string | null;
  installationDate?: string | null;
  attentionNotes?: string | null;
  contracts: AmcContract[];
  events: AmcEvent[];
  serviceReports: ServiceReport[];
  issues: FacilityIssue[];
}

function buildAssetMemory(m: MemoryInput): string[] {
  const now = new Date();
  const lines: string[] = [];

  // ── Sentence 1: who/what + age + current AMC status ─────────────────────────
  const ageStart = m.purchaseDate ? new Date(m.purchaseDate) : new Date(m.createdAt);
  const ageMonths = Math.max(0, Math.floor((now.getTime() - ageStart.getTime()) / (1000 * 60 * 60 * 24 * 30.4)));
  const ageStr = ageMonths < 1 ? "less than a month old"
    : ageMonths < 12 ? `${ageMonths} month${ageMonths === 1 ? "" : "s"} old`
    : `${(ageMonths / 12).toFixed(1)} years old`;

  // Find the live-active contract (active or expiring)
  const activeContract = m.contracts.find((c) => {
    const lc = computeAmcLifecycle({
      amc_start_date: c.amc_start_date,
      amc_end_date: c.amc_end_date,
      amc_visits_covered: c.amc_visits_covered,
      amc_visits_used: c.amc_visits_used,
      amc_terminated_at: c.amc_terminated_at,
    });
    return lc.status === "active" || lc.status === "expiring";
  });
  const pendingContract = m.contracts.find((c) => {
    const lc = computeAmcLifecycle({
      amc_start_date: c.amc_start_date,
      amc_end_date: c.amc_end_date,
      amc_visits_covered: c.amc_visits_covered,
      amc_visits_used: c.amc_visits_used,
      amc_terminated_at: c.amc_terminated_at,
    });
    return lc.isPendingActivation;
  });
  // Most recent terminated contract — if there's no active AMC, this is worth mentioning
  const recentlyTerminated = !activeContract
    ? m.contracts
        .filter((c) => c.amc_terminated_at)
        .sort((a, b) => new Date(b.amc_terminated_at!).getTime() - new Date(a.amc_terminated_at!).getTime())[0]
    : null;

  let sentence1 = `${m.assetName} (${m.assetCode}) is ${ageStr}`;
  if (activeContract) {
    const vendor = activeContract.procurement_vendors?.name ?? "vendor";
    const endStr = activeContract.amc_end_date ? formatDate(activeContract.amc_end_date) : "open-ended";
    sentence1 += ` and is currently under AMC with ${vendor} until ${endStr}`;
  } else if (pendingContract) {
    const vendor = pendingContract.procurement_vendors?.name ?? "vendor";
    const startStr = pendingContract.amc_start_date ? formatDate(pendingContract.amc_start_date) : "soon";
    sentence1 += `. AMC with ${vendor} activates ${startStr}`;
  } else if (m.contracts.length > 0) {
    sentence1 += ". No active AMC right now";
  } else {
    sentence1 += ". No AMC contract on record";
  }
  sentence1 += ".";
  lines.push(sentence1);

  // ── Termination context — if the most recent AMC was terminated, surface why
  if (recentlyTerminated && recentlyTerminated.amc_terminated_at) {
    const vendor = recentlyTerminated.procurement_vendors?.name ?? "vendor";
    const termDate = new Date(recentlyTerminated.amc_terminated_at);
    const daysSince = Math.max(0, Math.floor((now.getTime() - termDate.getTime()) / (1000 * 60 * 60 * 24)));
    const sinceStr = daysSince === 0 ? "today" : daysSince === 1 ? "yesterday" : `${daysSince} days ago`;
    let line = `Previous AMC with ${vendor} was terminated ${sinceStr}`;
    if (recentlyTerminated.amc_termination_reason) {
      line += ` — "${recentlyTerminated.amc_termination_reason}"`;
    }
    line += ".";
    lines.push(line);
  }

  // ── Sentence 2: breakdown frequency + pattern detection ─────────────────────
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate());
  const breakdowns = m.events.filter(
    (e) => e.event_type === "breakdown" && new Date(e.event_date) >= sixMonthsAgo
  );
  const allIssues6mo = m.issues.filter((i) => new Date(i.created_at) >= sixMonthsAgo);

  if (breakdowns.length > 0 || allIssues6mo.length > 0) {
    let sentence2 = "";
    if (breakdowns.length > 0) {
      sentence2 = `${breakdowns.length} breakdown${breakdowns.length === 1 ? "" : "s"} logged in the last 6 months`;
    } else if (allIssues6mo.length > 0) {
      sentence2 = `${allIssues6mo.length} issue${allIssues6mo.length === 1 ? "" : "s"} reported in the last 6 months`;
    }
    // Recurring-keyword detection from issue titles + breakdown descriptions
    const corpus = [
      ...allIssues6mo.map((i) => i.title.toLowerCase()),
      ...breakdowns.map((b) => b.issue_description.toLowerCase()),
    ].join(" ");
    const stopWords = new Set(["the", "and", "for", "with", "from", "this", "that", "not", "but", "very", "asset", "issue", "problem", "again"]);
    const wordCounts: Record<string, number> = {};
    for (const word of corpus.match(/[a-z]{4,}/g) ?? []) {
      if (stopWords.has(word)) continue;
      wordCounts[word] = (wordCounts[word] ?? 0) + 1;
    }
    const recurring = Object.entries(wordCounts).find(([, count]) => count >= 3);
    if (recurring) {
      sentence2 += ` — recurring keyword "${recurring[0]}" (${recurring[1]} times)`;
    }
    // MTTR — average days from event_date to confirmed_at on resolved events
    const resolvedDurations = m.events
      .filter((e) => e.confirmed_at)
      .map((e) => Math.max(0, (new Date(e.confirmed_at!).getTime() - new Date(e.event_date).getTime()) / (1000 * 60 * 60 * 24)));
    if (resolvedDurations.length > 0) {
      const mttr = resolvedDurations.reduce((s, d) => s + d, 0) / resolvedDurations.length;
      sentence2 += `. Average resolution time: ${mttr.toFixed(1)} day${mttr === 1 ? "" : "s"}`;
    }
    sentence2 += ".";
    lines.push(sentence2);
  } else if (m.contracts.length > 0 || m.events.length > 0) {
    lines.push("No breakdowns or issues in the last 6 months — the asset has been quiet.");
  }

  // ── Sentence 3: last service + next due signal ──────────────────────────────
  const lastEvent = m.events[0]; // events come pre-sorted desc
  const lastReport = m.serviceReports[0];
  const lastDate = (() => {
    const a = lastEvent ? new Date(lastEvent.event_date) : null;
    const b = (lastReport?.service_date || lastReport?.period_to) ? new Date((lastReport.service_date || lastReport.period_to)!) : (lastReport ? new Date(lastReport.created_at) : null);
    if (a && b) return a > b ? a : b;
    return a ?? b;
  })();
  const nextScheduled = m.events
    .map((e) => e.next_scheduled_date)
    .filter((d): d is string => !!d && new Date(d) >= now)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0];

  if (lastDate || nextScheduled) {
    let sentence3 = "";
    if (lastDate) {
      const daysSince = Math.floor((now.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24));
      sentence3 = `Last service ${daysSince === 0 ? "today" : daysSince === 1 ? "yesterday" : `${daysSince} days ago`}`;
    }
    if (nextScheduled) {
      const daysTo = Math.ceil((new Date(nextScheduled).getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      sentence3 += sentence3 ? `, next visit due in ${daysTo} day${daysTo === 1 ? "" : "s"}` : `Next visit due in ${daysTo} day${daysTo === 1 ? "" : "s"}`;
    }
    sentence3 += ".";
    lines.push(sentence3);
  } else if (activeContract) {
    // Active AMC but no events logged yet — flag the gap
    const daysActive = activeContract.amc_start_date
      ? Math.floor((now.getTime() - new Date(activeContract.amc_start_date).getTime()) / (1000 * 60 * 60 * 24))
      : 0;
    if (daysActive > 30) {
      lines.push(`No service visits logged in ${daysActive} days under this AMC — worth checking with the vendor.`);
    }
  }

  // ── Optional sentence 4: attention notes echo ──────────────────────────────
  if (m.attentionNotes?.trim()) {
    lines.push(`Standing instruction: ${m.attentionNotes.trim()}`);
  }

  return lines;
}

function AssetMemoryCard(props: MemoryInput) {
  const lines = buildAssetMemory(props);
  if (lines.length === 0) return null;
  return (
    <section className="rounded-lg border border-blue-200 bg-gradient-to-br from-blue-50/60 to-white p-4 space-y-2">
      <div className="flex items-center gap-2">
        <FileText className="h-4 w-4 text-blue-600" />
        <div className="text-xs uppercase tracking-wide font-semibold text-blue-900">Asset Memory</div>
        <div className="text-[10px] text-muted-foreground ml-auto">auto-summarised from this asset&apos;s data</div>
      </div>
      <div className="text-sm text-slate-700 leading-relaxed">
        {lines.map((l, i) => (
          <span key={i}>
            {l}{i < lines.length - 1 ? " " : ""}
          </span>
        ))}
      </div>
    </section>
  );
}

/* ── Vendor contact row with tap-to-call / WhatsApp / email ───────────────── */

function AmcContactRow({
  level, name, phone, email, assetName,
}: {
  level: "L1" | "L2" | "L3";
  name: string | null;
  phone: string | null;
  email: string | null;
  assetName: string;
}) {
  if (!name && !phone && !email) return null;
  // Normalise the phone for tel: + wa.me — strip everything that's not digits.
  // If the result is 10 digits we assume India and prefix 91; otherwise pass as-is.
  const digits = phone ? phone.replace(/\D/g, "") : "";
  const e164 = digits.length === 10 ? `91${digits}` : digits;
  const telHref = phone ? `tel:${phone.startsWith("+") ? phone : `+${e164}`}` : null;
  const waText = encodeURIComponent(`Hi ${name ?? "team"}, raising a service request for ${assetName}.`);
  const waHref = e164 ? `https://wa.me/${e164}?text=${waText}` : null;
  const mailHref = email ? `mailto:${email}?subject=${encodeURIComponent(`Service request — ${assetName}`)}` : null;

  return (
    <div className="flex items-center justify-between gap-2 py-1.5 px-2 rounded-md bg-muted/30">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold bg-blue-100 text-blue-700">
            {level}
          </span>
          <span className="text-sm font-medium truncate">{name ?? "—"}</span>
        </div>
        {phone && <div className="text-xs text-muted-foreground mt-0.5 ml-7">{phone}</div>}
        {email && <div className="text-xs text-muted-foreground ml-7">{email}</div>}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {telHref && (
          <a
            href={telHref}
            className="h-8 w-8 rounded-full flex items-center justify-center bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
            title="Call"
          >
            <Phone className="h-3.5 w-3.5" />
          </a>
        )}
        {waHref && (
          <a
            href={waHref}
            target="_blank"
            rel="noopener noreferrer"
            className="h-8 w-8 rounded-full flex items-center justify-center bg-green-100 text-green-700 hover:bg-green-200"
            title="WhatsApp"
          >
            <MessageCircle className="h-3.5 w-3.5" />
          </a>
        )}
        {mailHref && (
          <a
            href={mailHref}
            className="h-8 w-8 rounded-full flex items-center justify-center bg-blue-100 text-blue-700 hover:bg-blue-200"
            title="Email"
          >
            <Mail className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    </div>
  );
}

/* ── Documents Section ─────────────────────────────────────────── */

const TIER_CHIP: Record<AssetDocumentTier, string> = {
  commercial: "bg-amber-100 text-amber-700",
  operational: "bg-blue-100 text-blue-700",
};

const DOC_LABELS = [
  "Purchase Invoice", "Warranty Card", "AMC Contract", "Tax Invoice",
  "Installation Photo", "User Manual", "Service Report", "Inspection Certificate",
  "Floor Plan", "Other",
];

const ACCEPTED = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_SIZE = 10 * 1024 * 1024;

function DocumentsSection({
  assetId, docs, loaded, userRole, presetInvoice, onRefresh,
}: {
  assetId: string;
  docs: AssetDocument[];
  loaded: boolean;
  userRole: string;
  presetInvoice: boolean;
  onRefresh: () => void;
}) {
  const [showUpload, setShowUpload] = useState(presetInvoice);
  const [alsoCovers, setAlsoCovers] = useState<Set<string>>(new Set());
  const [assetChoices, setAssetChoices] = useState<Array<{ id: string; name: string; asset_code: string; location?: { name: string } | null }>>([]);
  const [alsoFilter, setAlsoFilter] = useState("");
  const [uploading, setUploading] = useState(false);
  const [tier, setTier] = useState<AssetDocumentTier>(presetInvoice ? "commercial" : "operational");
  const [label, setLabel] = useState(presetInvoice ? "Purchase Invoice" : "Other");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  // The banner's "Upload invoice" can be clicked while this tab is already open.
  useEffect(() => {
    if (presetInvoice) { setShowUpload(true); setTier("commercial"); setLabel("Purchase Invoice"); }
  }, [presetInvoice]);

  const isInvoiceLabel = label === "Purchase Invoice" || label === "Tax Invoice";
  useEffect(() => {
    if (!showUpload || !isInvoiceLabel || assetChoices.length > 0) return;
    fetch("/api/facility/assets")
      .then((r) => r.json())
      .then((j) => setAssetChoices(((j.data ?? []) as typeof assetChoices).filter((a) => a.id !== assetId)))
      .catch(() => setAssetChoices([]));
  }, [showUpload, isInvoiceLabel, assetChoices.length, assetId]);

  const canUpload = ["admin", "manager", "fms", "accounts", "office_admin", "coordinator", "it_manager"].includes(userRole);
  const canDelete = ["admin", "manager"].includes(userRole);

  async function handleUpload() {
    if (!file) return;
    setUploading(true);
    try {
      const supabase = createClient();
      const ext = file.name.split(".").pop() ?? "bin";
      const path = `asset-docs/${assetId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const { error: upErr } = await supabase.storage.from("procurement-docs").upload(path, file);
      if (upErr) throw new Error(upErr.message);
      const { data: urlData } = supabase.storage.from("procurement-docs").getPublicUrl(path);

      const res = await fetch(`/api/facility/assets/${assetId}/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier,
          label,
          file_url: urlData.publicUrl,
          file_name: file.name,
          file_size: file.size,
          mime_type: file.type,
          notes: notes || undefined,
          also_asset_ids: isInvoiceLabel && alsoCovers.size > 0 ? [...alsoCovers] : undefined,
        }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(typeof j.error === "string" ? j.error : "Upload failed");
      }
      toast.success(alsoCovers.size > 0 && isInvoiceLabel ? `Invoice attached to ${alsoCovers.size + 1} assets` : "Document uploaded");
      setShowUpload(false);
      setFile(null);
      setNotes("");
      setAlsoCovers(new Set());
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(docId: string) {
    if (!confirm("Delete this document?")) return;
    setDeleting(docId);
    try {
      const res = await fetch(`/api/facility/assets/${assetId}/documents?doc_id=${docId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
      toast.success("Document deleted");
      onRefresh();
    } catch {
      toast.error("Failed to delete document");
    } finally {
      setDeleting(null);
    }
  }

  if (!loaded) return <div className="py-12 text-center text-sm text-muted-foreground">Loading documents…</div>;

  const commercial = docs.filter(d => d.tier === "commercial");
  const operational = docs.filter(d => d.tier === "operational");

  return (
    <div className="space-y-4">
      {/* Upload form */}
      {canUpload && (
        <div>
          {!showUpload ? (
            <Button size="sm" variant="outline" onClick={() => setShowUpload(true)}>
              <Upload className="h-4 w-4 mr-1" /> Upload Document
            </Button>
          ) : (
            <div className="rounded-lg border bg-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium">Upload Document</div>
                <button onClick={() => { setShowUpload(false); setFile(null); }}>
                  <X className="h-4 w-4 text-muted-foreground" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Access Tier</label>
                  <select
                    value={tier}
                    onChange={(e) => setTier(e.target.value as AssetDocumentTier)}
                    className="w-full h-9 px-2 rounded-md border bg-background text-sm"
                  >
                    <option value="operational">Operational (FMS, IT)</option>
                    <option value="commercial">Commercial (Accounts, Finance)</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Label</label>
                  <select
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    className="w-full h-9 px-2 rounded-md border bg-background text-sm"
                  >
                    {DOC_LABELS.map(l => <option key={l} value={l}>{l}</option>)}
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Notes (optional)</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Invoice for July 2025 servicing"
                  className="w-full h-9 px-2 rounded-md border bg-background text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">File (PDF, JPEG, PNG, WebP — max 10 MB)</label>
                {file ? (
                  <div className="flex items-center gap-2 text-sm">
                    <FileText className="h-4 w-4 text-primary" />
                    <span className="truncate">{file.name}</span>
                    <span className="text-xs text-muted-foreground">({(file.size / 1024).toFixed(0)} KB)</span>
                    <button onClick={() => setFile(null)}><X className="h-3.5 w-3.5 text-muted-foreground" /></button>
                  </div>
                ) : (
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.webp"
                    className="text-sm"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (!ACCEPTED.includes(f.type)) { toast.error("Unsupported file type"); return; }
                      if (f.size > MAX_SIZE) { toast.error("File too large (max 10 MB)"); return; }
                      setFile(f);
                    }}
                  />
                )}
              </div>
              {isInvoiceLabel && (
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">
                    This invoice also covers (optional) — tick every other asset listed on it, in any location
                  </label>
                  <input
                    value={alsoFilter}
                    onChange={(e) => setAlsoFilter(e.target.value)}
                    placeholder="Search by name, code or location"
                    className="w-full h-8 px-2 rounded-md border bg-background text-xs"
                  />
                  <div className="max-h-40 overflow-y-auto rounded-md border p-1">
                    {assetChoices
                      .filter((a) => `${a.name} ${a.asset_code} ${a.location?.name ?? ""}`.toLowerCase().includes(alsoFilter.toLowerCase()))
                      .slice(0, 100)
                      .map((a) => (
                        <label key={a.id} className="flex items-center gap-2 px-1 py-0.5 text-xs hover:bg-muted/50 rounded">
                          <input
                            type="checkbox"
                            checked={alsoCovers.has(a.id)}
                            onChange={() => setAlsoCovers((prev) => {
                              const next = new Set(prev);
                              if (next.has(a.id)) next.delete(a.id); else next.add(a.id);
                              return next;
                            })}
                          />
                          <span className="font-mono">{a.asset_code}</span>
                          <span className="truncate">{a.name}</span>
                          <span className="ml-auto text-muted-foreground">{a.location?.name ?? ""}</span>
                        </label>
                      ))}
                    {assetChoices.length === 0 && <div className="p-2 text-xs text-muted-foreground">No other assets to choose from.</div>}
                  </div>
                </div>
              )}
              <Button size="sm" onClick={handleUpload} disabled={uploading || !file}>
                {uploading && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                Upload
              </Button>
            </div>
          )}
        </div>
      )}

      {docs.length === 0 && (
        <div className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">
          <FileText className="h-6 w-6 mx-auto mb-2 opacity-30" />
          <p>No documents attached to this asset yet.</p>
        </div>
      )}

      {/* Commercial docs */}
      {commercial.length > 0 && (
        <DocGroup
          title="Commercial Documents"
          tier="commercial"
          docs={commercial}
          canDelete={canDelete}
          deleting={deleting}
          onDelete={handleDelete}
        />
      )}

      {/* Operational docs */}
      {operational.length > 0 && (
        <DocGroup
          title="Operational Documents"
          tier="operational"
          docs={operational}
          canDelete={canDelete}
          deleting={deleting}
          onDelete={handleDelete}
        />
      )}
    </div>
  );
}

function DocGroup({
  title, tier, docs, canDelete, deleting, onDelete,
}: {
  title: string;
  tier: AssetDocumentTier;
  docs: AssetDocument[];
  canDelete: boolean;
  deleting: string | null;
  onDelete: (id: string) => void;
}) {
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">{title}</div>
        <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full font-medium", TIER_CHIP[tier])}>
          {tier}
        </span>
      </div>
      <div className="space-y-1.5">
        {docs.map((d) => (
          <div key={d.id} className="flex items-center gap-3 rounded-lg border bg-card p-3 text-sm">
            <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{d.label}</div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {d.file_name && <span className="truncate max-w-[200px]">{d.file_name}</span>}
                {d.file_size && <span>{(d.file_size / 1024).toFixed(0)} KB</span>}
                {d.uploader && <span>by {d.uploader.full_name}</span>}
                <span>{formatDate(d.created_at)}</span>
              </div>
              {d.notes && <div className="text-xs text-muted-foreground mt-0.5">{d.notes}</div>}
            </div>
            <a
              href={d.file_url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-primary hover:underline shrink-0"
            >
              View
            </a>
            {canDelete && (
              <button
                onClick={() => onDelete(d.id)}
                disabled={deleting === d.id}
                className="text-muted-foreground hover:text-destructive shrink-0"
              >
                {deleting === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function Field({ label, value, icon, mono }: { label: string; value: string; icon?: React.ReactNode; mono?: boolean }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground flex items-center gap-1">
        {icon} {label}
      </div>
      <div className={cn("mt-0.5", mono && "font-mono text-xs")}>{value}</div>
    </div>
  );
}

function Stat({ label, value, highlight }: { label: string; value: string | number; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className={cn("font-semibold", highlight && "text-red-600")}>{value}</span>
    </div>
  );
}


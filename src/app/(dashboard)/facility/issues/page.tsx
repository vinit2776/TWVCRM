"use client";

/**
 * Facility Issues — list page (mobile-first; card grid on every breakpoint).
 *
 * Default view: grouped by assignee, "Unclaimed" pinned first so unowned
 * tickets stay visible instead of disappearing until someone claims them.
 * Each assignee's tickets split into Open/Closed tabs (Closed = resolved +
 * closed — anything off their plate, whether or not it's gone through the
 * final admin-only Close step).
 *
 * Filters: search, scope, status, priority, location, assigned_to, sla_breached.
 * Top-right action: Work Order → opens FacilityReportWizard.
 */

import { SPEND_TONE_CLASSES } from "@/components/facility/task-spend-card";
import { useTaskSpendSummary, type TaskSpendSummary } from "@/hooks/use-task-spend-summary";
import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Plus, Search, Filter, X, Wifi, AlertTriangle, ChevronRight, RefreshCw, ChevronDown, UserPlus, User, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn, getInitials } from "@/lib/utils";
import { FacilityReportWizard } from "@/components/facility/report-wizard";
import { DelegateTaskDialog } from "@/components/facility/delegate-task-dialog";
import { LifecycleStepper } from "@/components/facility/lifecycle-stepper";
import { ComplaintsQueue } from "@/components/facility/complaints-queue";
import { FacilityViewTabs } from "@/components/facility/facility-view-tabs";
import {
  PRIORITY_LIST, PRIORITY_STYLES, SCOPE_LABEL, STATUS_LIST, STATUS_STYLES, kpiPointsStyle,
  timeAgo, timeUntil,
} from "@/lib/facility-ui";
import type {
  FacilityIssue, FacilityIssuePriority, FacilityIssueStatus, FacilityScope,
} from "@/types";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { pushTrailEntry } from "@/lib/nav-trail";

interface Location { id: string; name: string; code: string }

const ACTIVE_STATUSES = new Set<FacilityIssueStatus>(["new", "acknowledged", "in_progress", "reopened"]);
// "Closed" from an assignee's own point of view — resolved-but-not-yet-closed
// still reads as done to them, even though an admin hasn't closed it yet.
const DONE_STATUSES = new Set<FacilityIssueStatus>(["resolved", "closed"]);

const UNCLAIMED_KEY = "__unclaimed";

interface AssigneeGroup {
  key: string;
  name: string;
  openItems: FacilityIssue[];
  closedItems: FacilityIssue[];
}

export default function FacilityIssuesPage() {
  return (
    <Suspense fallback={<div className="p-4 md:p-6 text-sm text-muted-foreground">Loading…</div>}>
      <FacilityIssuesPageInner />
    </Suspense>
  );
}

function FacilityIssuesPageInner() {
  const searchParams = useSearchParams();
  const [issues, setIssues] = useState<FacilityIssue[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [loading, setLoading] = useState(true);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [complaintsRefresh, setComplaintsRefresh] = useState(0);
  const [delegateOpen, setDelegateOpen] = useState(false);
  // Groups that are all-closed (nothing open) start collapsed; anyone with
  // open work stays visible by default.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  // Per-group Open/Closed tab — defaults to whichever bucket actually has
  // items, computed lazily the first time each group is seen (see render).
  const [groupTab, setGroupTab] = useState<Record<string, "open" | "closed">>({});

  // ---- filters -------------------------------------------------------------
  // Seeded from the URL on first render so links like Team KPI's
  // "?assigned_to=<id>&only_open=true" actually pre-filter the list.
  const [search, setSearch] = useState("");
  const [statusFilters, setStatusFilters] = useState<FacilityIssueStatus[]>([]);
  const [priority, setPriority] = useState<FacilityIssuePriority | "">("");
  const [locationId, setLocationId] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(() => searchParams.get("only_open") === "true");
  const [onlyMine, setOnlyMine] = useState(false);
  const [onlyReportedByMe, setOnlyReportedByMe] = useState(false);
  const [onlyUnowned, setOnlyUnowned] = useState(false);
  const [slaBreached, setSlaBreached] = useState(false);
  const [assignedToFilter, setAssignedToFilter] = useState(() => searchParams.get("assigned_to") ?? "");
  const [attentionTile, setAttentionTile] = useState<AttentionTile | null>(null);
  const [spendFilter, setSpendFilter] = useState<SpendFilter | null>(null);
  const { summary: spend } = useTaskSpendSummary();
  const [filtersOpen, setFiltersOpen] = useState(() => !!searchParams.get("assigned_to"));

  const fetchData = async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (priority) params.set("priority", priority);
    if (locationId) params.set("location_id", locationId);
    if (slaBreached) params.set("sla_breached", "true");
    if (onlyMine) params.set("assigned_to", "me");
    else if (onlyUnowned) params.set("assigned_to", "unassigned");
    if (onlyReportedByMe) params.set("reported_by", "me");
    // Note: assignedToFilter (the "Assigned to" person picker) is applied
    // client-side in `filtered` below, not here — sending it server-side would
    // shrink `issues` to just that person's tasks, collapsing the picker's own
    // option list down to a single name the moment you pick someone.
    if (statusFilters.length > 0) {
      for (const s of statusFilters) params.append("status", s);
    } else if (onlyUnowned) {
      params.append("status", "new");
      params.append("status", "reopened");
    } else if (onlyOpen) {
      params.set("only_open", "true");
    }

    try {
      const res = await fetch(`/api/facility/issues?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load tasks");
      setIssues(json.data || []);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load tasks");
      setIssues([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetch("/api/locations?is_active=true")
      .then((r) => r.json())
      .then((j) => setLocations(j.data || []));
  }, []);

  useEffect(() => {
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priority, locationId, slaBreached, onlyMine, onlyReportedByMe, onlyOpen, onlyUnowned, statusFilters]);

  // Distinct assignees currently present in the loaded set — only people who
  // actually have a task show up, so the dropdown doesn't list the whole company.
  const assigneeOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const i of issues) {
      if (i.assignee) byId.set(i.assignee.id, i.assignee.full_name);
    }
    return [...byId.entries()]
      .map(([id, full_name]) => ({ id, full_name }))
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }, [issues]);

  // Client-side text search + sort for unowned view
  const filtered = useMemo(() => {
    let result = issues;
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((i) =>
        i.title.toLowerCase().includes(q) ||
        i.issue_number.toLowerCase().includes(q) ||
        (i.description ?? "").toLowerCase().includes(q) ||
        (i.location?.name ?? "").toLowerCase().includes(q)
      );
    }
    if (assignedToFilter) {
      result = result.filter((i) => i.assigned_to === assignedToFilter);
    }
    if (attentionTile) {
      result = result.filter((i) => matchesAttentionTile(i, attentionTile));
    }
    if (spendFilter && spend) {
      result = result.filter((i) => matchesSpendFilter(spend[i.id], spendFilter));
    }
    if (onlyUnowned) {
      // Sort: claim_sla_breached first, then by priority (critical → low), then by created_at
      const PRIORITY_WEIGHT: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
      result = [...result].sort((a, b) => {
        const aBreached = a.claim_sla_breached ? 0 : 1;
        const bBreached = b.claim_sla_breached ? 0 : 1;
        if (aBreached !== bBreached) return aBreached - bBreached;
        const aPri = PRIORITY_WEIGHT[a.priority] ?? 4;
        const bPri = PRIORITY_WEIGHT[b.priority] ?? 4;
        if (aPri !== bPri) return aPri - bPri;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });
    }
    return result;
  }, [issues, search, onlyUnowned, assignedToFilter, attentionTile, spend, spendFilter]);

  // Group by assignee — "Unclaimed" pinned first (own bucket so tickets
  // nobody owns stay visible instead of disappearing until claimed), then
  // one group per person alphabetically. Each group splits into open/closed
  // so a technician can see "what's on my plate" vs "what I've finished"
  // without status jargon.
  const groupedByAssignee = useMemo(() => {
    const map = new Map<string, { name: string; items: FacilityIssue[] }>();
    for (const issue of filtered) {
      const key = issue.assignee?.id ?? UNCLAIMED_KEY;
      const name = issue.assignee?.full_name ?? "Unclaimed";
      if (!map.has(key)) map.set(key, { name, items: [] });
      map.get(key)!.items.push(issue);
    }
    const groups: AssigneeGroup[] = [...map.entries()].map(([key, { name, items }]) => ({
      key,
      name,
      openItems: items.filter((i) => ACTIVE_STATUSES.has(i.status)),
      closedItems: items.filter((i) => DONE_STATUSES.has(i.status)),
    }));
    groups.sort((a, b) => {
      if (a.key === UNCLAIMED_KEY) return -1;
      if (b.key === UNCLAIMED_KEY) return 1;
      return a.name.localeCompare(b.name);
    });
    return groups;
  }, [filtered]);

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const tabFor = (group: AssigneeGroup): "open" | "closed" =>
    groupTab[group.key] ?? (group.openItems.length > 0 ? "open" : "closed");

  // One-line summary shown under the group name without expanding the card —
  // answers "what's this person on right now" at a glance.
  const groupStats = (group: AssigneeGroup): string | null => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const resolvedToday = group.closedItems.filter((i) => {
      const at = i.resolved_at ?? i.closed_at;
      return at && new Date(at) >= todayStart;
    }).length;
    const inProgress = group.openItems.filter((i) => i.status === "in_progress").length;
    const oldestOpenDays = group.openItems.length > 0
      ? Math.floor((Date.now() - Math.min(...group.openItems.map((i) => new Date(i.created_at).getTime()))) / 86_400_000)
      : null;

    const parts: string[] = [];
    if (resolvedToday > 0) parts.push(`${resolvedToday} resolved today`);
    if (inProgress > 0) parts.push(`${inProgress} in progress`);
    if (oldestOpenDays !== null && oldestOpenDays > 0) parts.push(`oldest open ${oldestOpenDays}d`);
    return parts.length > 0 ? parts.join(" · ") : null;
  };

  if (searchParams.get("view") === "complaints") {
    return (
      <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-4">
        <PageBreadcrumb resetTo={{ label: "Issues" }} />
        <div>
          <h1 className="text-xl md:text-2xl font-semibold">Tasks / Work Orders</h1>
          <p className="text-xs md:text-sm text-muted-foreground">Customer complaints and requests from WhatsApp, to assess and act on</p>
        </div>
        <FacilityViewTabs active="complaints" refreshKey={complaintsRefresh} />
        <ComplaintsQueue onChanged={() => setComplaintsRefresh((n) => n + 1)} />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-4">
      <PageBreadcrumb resetTo={{ label: "Issues" }} />
      {/* ───── Header ──────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl md:text-2xl font-semibold">Tasks / Work Orders</h1>
          <p className="text-xs md:text-sm text-muted-foreground">
            All tickets · grouped by assignee
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={fetchData} title="Refresh" className="hidden sm:inline-flex">
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDelegateOpen(true)}>
            <UserPlus className="h-4 w-4 mr-1" /> Task
          </Button>
          <Button size="sm" onClick={() => setWizardOpen(true)}>
            <Plus className="h-4 w-4 mr-1" /> Work Order
          </Button>
        </div>
      </div>

      <FacilityViewTabs active="work" />

      <ActivityFeed activeTile={attentionTile} onTile={setAttentionTile} shown={attentionTile ? filtered.length : null} />

      {/* ───── Search + filter toggle ──────────────────────────────────────── */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, number, location, comments…"
            className="pl-9"
          />
        </div>
        <Button
          variant={filtersOpen ? "default" : "outline"}
          size="icon"
          onClick={() => setFiltersOpen((v) => !v)}
          title="Filters"
        >
          <Filter className="h-4 w-4" />
        </Button>
      </div>

      {/* ───── Quick filter chips (always visible) ────────────────────────── */}
      <div className="flex flex-wrap gap-1.5">
        <Chip active={onlyUnowned} onClick={() => { setOnlyUnowned((v) => !v); setOnlyOpen(false); setOnlyMine(false); setAssignedToFilter(""); setStatusFilters([]); }}>
          Unclaimed{issues.filter((i) => !i.assigned_to && (i.status === "new" || i.status === "reopened")).length > 0 && !onlyUnowned && (
            <span className="ml-1 bg-amber-500 text-white text-[9px] px-1 py-0.5 rounded-full font-bold">
              {issues.filter((i) => !i.assigned_to && (i.status === "new" || i.status === "reopened")).length}
            </span>
          )}
        </Chip>
        <Chip active={onlyOpen} onClick={() => { setOnlyOpen((v) => !v); setOnlyUnowned(false); setStatusFilters([]); }}>Open only</Chip>
        <Chip active={onlyMine} onClick={() => { setOnlyMine((v) => !v); setOnlyUnowned(false); setAssignedToFilter(""); }}>Mine</Chip>
        {/* Deliberately does NOT clear onlyUnowned, unlike the Mine chip above.
            Mine and Unclaimed both write `assigned_to`, so they are genuinely
            exclusive; this one writes `reported_by`, which composes with either.
            "Created by me" + "Unclaimed" is the useful view of work you handed
            out that nobody has picked up yet. */}
        <Chip active={onlyReportedByMe} onClick={() => setOnlyReportedByMe((v) => !v)}>Created by me</Chip>
        <Chip active={slaBreached} onClick={() => setSlaBreached((v) => !v)}>
          <AlertTriangle className="h-3 w-3 mr-1 inline" /> Overdue <span className="opacity-70 ml-0.5">(TAT)</span>
        </Chip>
        {(statusFilters.length > 0 || priority || locationId || assignedToFilter) && (
          <button
            type="button"
            onClick={() => { setStatusFilters([]); setPriority(""); setLocationId(""); setAssignedToFilter(""); }}
            className="px-2 py-1 text-xs rounded-full border border-dashed text-muted-foreground hover:bg-muted/40 inline-flex items-center"
          >
            <X className="h-3 w-3 mr-1" /> Clear
          </button>
        )}
      </div>

      {spend && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground mr-1">Spend</span>
          {SPEND_FILTERS.map((f) => (
            <Chip key={f.key} active={spendFilter === f.key} onClick={() => setSpendFilter((cur) => (cur === f.key ? null : f.key))}>
              {f.label}
            </Chip>
          ))}
        </div>
      )}

      {/* ───── Filter drawer ───────────────────────────────────────────────── */}
      {filtersOpen && (
        <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
          <div>
            <div className="text-xs font-medium mb-1.5">Priority</div>
            <div className="flex flex-wrap gap-1.5">
              {PRIORITY_LIST.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriority((cur) => cur === p ? "" : p)}
                  className={cn(
                    "min-h-[44px] px-3 py-1 text-xs rounded-full border inline-flex items-center gap-1",
                    priority === p ? "bg-[#015E65] text-white border-[#015E65]" : "bg-background",
                  )}
                >
                  <span className={cn("h-2 w-2 rounded-full", PRIORITY_STYLES[p].dot)} />
                  {PRIORITY_STYLES[p].label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium mb-1.5">Status</div>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_LIST.map((s) => {
                const sel = statusFilters.includes(s);
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      setOnlyOpen(false);
                      setStatusFilters((cur) =>
                        cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]
                      );
                    }}
                    className={cn(
                      "min-h-[44px] px-3 py-1 text-xs rounded-full border",
                      sel ? "bg-[#015E65] text-white border-[#015E65]" : "bg-background",
                    )}
                  >{STATUS_STYLES[s].label}</button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium mb-1.5">Location</div>
            <select
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className="h-9 px-2 rounded-md border bg-background text-sm w-full"
            >
              <option value="">All locations</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </div>

          <div>
            <div className="text-xs font-medium mb-1.5">Assigned to</div>
            <select
              value={assignedToFilter}
              onChange={(e) => {
                setAssignedToFilter(e.target.value);
                if (e.target.value) { setOnlyMine(false); setOnlyUnowned(false); }
              }}
              className="h-9 px-2 rounded-md border bg-background text-sm w-full"
            >
              <option value="">Everyone</option>
              {assigneeOptions.map((a) => (
                <option key={a.id} value={a.id}>{a.full_name}</option>
              ))}
            </select>
            {assigneeOptions.length === 0 && (
              <p className="text-[11px] text-muted-foreground mt-1">
                No one has a task in the currently loaded set — clear other filters to widen it.
              </p>
            )}
          </div>
        </div>
      )}

      {/* ───── Issue list — grouped by assignee ─────────────────────────────── */}
      {loading ? (
        <div className="text-sm text-muted-foreground py-12 text-center">Loading issues…</div>
      ) : filtered.length === 0 ? (
        <div className="text-sm text-muted-foreground py-12 text-center">
          <Wifi className="h-10 w-10 mx-auto opacity-30 mb-3" />
          No issues match these filters.
        </div>
      ) : spendFilter ? (
        // Flat, so resolved tickets are not hidden behind each person's "Closed" tab.
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtered.map((i) => <IssueCard key={i.id} issue={i} spend={spend?.[i.id]} />)}
        </div>
      ) : (
        <div className="space-y-3">
          {groupedByAssignee.map((group) => {
            const collapsed = collapsedGroups.has(group.key);
            const tab = tabFor(group);
            const activeItems = tab === "open" ? group.openItems : group.closedItems;
            const breachedCount = group.openItems.filter((i) => i.sla_breached).length;
            const isUnclaimed = group.key === UNCLAIMED_KEY;
            const stats = groupStats(group);

            return (
              <div key={group.key} className="rounded-lg border overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleGroup(group.key)}
                  className={cn(
                    "w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-muted/30 transition-colors",
                    isUnclaimed ? "bg-amber-50/60" : "bg-muted/10",
                  )}
                >
                  <span className={cn(
                    "h-7 w-7 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0",
                    isUnclaimed ? "bg-amber-200 text-amber-800" : "bg-[#015E65]/15 text-[#015E65]",
                  )}>
                    {isUnclaimed ? <User className="h-3.5 w-3.5" /> : getInitials(group.name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium shrink-0">{group.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {group.openItems.length} open · {group.closedItems.length} closed
                      </span>
                      {breachedCount > 0 && (
                        <span className="text-[10px] text-red-600 font-medium inline-flex items-center gap-0.5">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          {breachedCount} overdue
                        </span>
                      )}
                    </div>
                    {!isUnclaimed && stats && (
                      <div className="text-[11px] text-muted-foreground mt-0.5">{stats}</div>
                    )}
                  </div>
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 ml-auto text-muted-foreground transition-transform duration-150 shrink-0",
                      collapsed && "-rotate-90",
                    )}
                  />
                </button>

                {!collapsed && (
                  <div className="p-3 space-y-3">
                    {group.openItems.length > 0 && group.closedItems.length > 0 && (
                      <div className="flex items-center gap-1 rounded-md bg-muted/40 p-0.5 w-fit">
                        <button
                          type="button"
                          onClick={() => setGroupTab((prev) => ({ ...prev, [group.key]: "open" }))}
                          className={cn(
                            "px-3 py-1 text-xs font-medium rounded-sm transition min-h-[36px]",
                            tab === "open" ? "bg-background shadow-sm" : "text-muted-foreground",
                          )}
                        >Open ({group.openItems.length})</button>
                        <button
                          type="button"
                          onClick={() => setGroupTab((prev) => ({ ...prev, [group.key]: "closed" }))}
                          className={cn(
                            "px-3 py-1 text-xs font-medium rounded-sm transition min-h-[36px]",
                            tab === "closed" ? "bg-background shadow-sm" : "text-muted-foreground",
                          )}
                        >Closed ({group.closedItems.length})</button>
                      </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {activeItems.map((i) => (
                        <IssueCard key={i.id} issue={i} spend={spend?.[i.id]} />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <FacilityReportWizard
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onCreated={() => fetchData()}
      />

      <DelegateTaskDialog
        open={delegateOpen}
        onOpenChange={setDelegateOpen}
        onCreated={() => fetchData()}
      />
    </div>
  );
}

interface ActivityIssue {
  issue_number: string; title: string; task_type: string; status: string; scope: string; priority: string;
  reported_at: string | null; resolved_at: string | null; sla_target_at: string | null;
  location: { name: string } | null; assignee: { full_name: string } | null;
}
interface ActivityRow {
  id: string;
  issue_id: string;
  event_type: string;
  actor_label: string | null;
  message: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
  collaborators_added: number;
  issue: ActivityIssue | null;
}
interface ActivityAttention {
  overdue: number; oldest_overdue: { issue_number: string; hours: number } | null;
  due_soon: number; unclaimed: number; critical: number; reopened_week: number;
}
interface ActivityWeekly { resolved: number; on_time: number; avg_hours: number | null; busiest: { name: string; count: number } | null }

function formatSpan(ms: number): string {
  const mins = Math.max(Math.round(ms / 60_000), 1);
  if (mins < 60) return `${mins}m`;
  const hours = mins / 60;
  if (hours < 48) return `${Math.floor(hours)}h${mins % 60 ? ` ${mins % 60}m` : ""}`;
  return `${Math.round(hours / 24)}d`;
}

// Plain-English outcome for a ticket's latest event, plus an on-time/late tag
// when the ticket is done. TAT is judged from the ticket's own resolved_at.
function describeActivity(r: ActivityRow): { text: string; tag?: { label: string; tone: "ok" | "bad" | "warn" } } {
  const i = r.issue;
  const who = r.actor_label ?? "Someone";
  const done = r.event_type === "resolved" || (r.event_type === "status_changed" && r.payload?.to === "closed");
  if (done && i?.resolved_at && i.reported_at) {
    const took = new Date(i.resolved_at).getTime() - new Date(i.reported_at).getTime();
    const by = i.assignee?.full_name ?? who;
    if (!i.sla_target_at) return { text: `${r.event_type === "resolved" ? "Resolved" : "Closed"} by ${by} in ${formatSpan(took)}` };
    const tat = new Date(i.sla_target_at).getTime() - new Date(i.reported_at).getTime();
    const late = new Date(i.resolved_at).getTime() - new Date(i.sla_target_at).getTime();
    return {
      text: `${r.event_type === "resolved" ? "Resolved" : "Closed"} by ${by} in ${formatSpan(took)} (TAT ${formatSpan(tat)})`,
      tag: late <= 0 ? { label: "on time", tone: "ok" } : { label: `late by ${formatSpan(late)}`, tone: "bad" },
    };
  }
  const collab = r.collaborators_added > 0 ? ` · +${r.collaborators_added} collaborator${r.collaborators_added > 1 ? "s" : ""}` : "";
  if (r.event_type === "reopened") return { text: `Reopened by ${who}${collab}`, tag: { label: "reopened", tone: "warn" } };
  if (r.event_type === "claimed") return { text: `${who} picked this up${collab}` };
  const overdue = i && ["new", "acknowledged", "in_progress", "reopened"].includes(i.status) && i.sla_target_at && new Date(i.sla_target_at).getTime() < Date.now();
  return { text: `${r.message ?? "Updated"}${collab}`, tag: overdue ? { label: "overdue", tone: "bad" } : undefined };
}

const TAG_TONE = { ok: "bg-emerald-50 text-emerald-700", bad: "bg-red-50 text-red-700", warn: "bg-amber-50 text-amber-700" } as const;

function dayGroup(iso: string): string {
  const d = new Date(iso);
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((startOfToday.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return "Earlier this week";
  return "Older";
}

// Overview above the grouped list: what needs attention now, one row per
// ticket (not per event), and a weekly roll-up. Independent of the filters
// of the grouped-by-assignee list below.
type AttentionTile = "overdue" | "due_soon" | "unclaimed" | "critical" | "reopened";

const OPEN_ISSUE_STATUSES = ["new", "acknowledged", "in_progress", "reopened"];
const TILE_HOUR_MS = 3_600_000;

// Mirrors the counts in /api/facility/issues/activity so a tile's number and
// the list it opens agree. "Reopened" uses the current status: the tile counts
// tickets reopened this week, which can include ones since resolved again.
function matchesAttentionTile(i: FacilityIssue, tile: AttentionTile): boolean {
  const open = OPEN_ISSUE_STATUSES.includes(i.status);
  const now = Date.now();
  const due = i.sla_target_at ? new Date(i.sla_target_at).getTime() : null;
  switch (tile) {
    case "overdue": return open && due !== null && due < now;
    case "due_soon": return open && due !== null && due >= now && due <= now + 4 * TILE_HOUR_MS;
    case "unclaimed": return (i.status === "new" || i.status === "reopened") && !i.assigned_to && new Date(i.reported_at).getTime() < now - 6 * TILE_HOUR_MS;
    case "critical": return open && i.priority === "critical";
    case "reopened": return i.status === "reopened";
  }
}

function ActivityFeed({ activeTile, onTile, shown }: { activeTile: AttentionTile | null; onTile: (t: AttentionTile | null) => void; shown: number | null }) {
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [attention, setAttention] = useState<ActivityAttention | null>(null);
  const [weekly, setWeekly] = useState<ActivityWeekly | null>(null);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<string>("all");

  useEffect(() => {
    fetch("/api/facility/issues/activity")
      .then((r) => r.json())
      .then((j) => { setRows(j.data ?? []); setAttention(j.attention ?? null); setWeekly(j.weekly ?? null); })
      .finally(() => setLoading(false));
  }, []);

  if (!loading && rows.length === 0 && !attention) return null;

  const scopes = [...new Set(rows.map((r) => r.issue?.scope).filter((x): x is string => !!x))];
  const visible = scopeFilter === "all" ? rows : rows.filter((r) => r.issue?.scope === scopeFilter);
  const tiles: { key: AttentionTile; label: string; value: number; detail?: string; tone: "bad" | "warn" | "neutral" }[] = attention ? [
    { key: "overdue", label: "Overdue", value: attention.overdue, detail: attention.oldest_overdue ? `oldest: ${formatSpan(attention.oldest_overdue.hours * 3_600_000)}, ${attention.oldest_overdue.issue_number}` : undefined, tone: "bad" },
    { key: "due_soon", label: "Due in 4h", value: attention.due_soon, tone: "warn" },
    { key: "unclaimed", label: "Unclaimed 6h+", value: attention.unclaimed, tone: "warn" },
    { key: "critical", label: "Critical open", value: attention.critical, tone: "bad" },
    { key: "reopened", label: "Reopened this week", value: attention.reopened_week, tone: "neutral" },
  ] : [];
  const TILE_TONE = { bad: "bg-red-50 text-red-700", warn: "bg-amber-50 text-amber-700", neutral: "bg-muted/40 text-muted-foreground" } as const;

  let lastGroup = "";
  return (
    <div className="rounded-lg border overflow-hidden">
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-muted/30 transition-colors bg-muted/10"
      >
        <span className="text-sm font-medium">Overview</span>
        <span className="text-xs text-muted-foreground">what needs attention and what just happened</span>
        <ChevronDown className={cn("h-3.5 w-3.5 ml-auto text-muted-foreground transition-transform duration-150", collapsed && "-rotate-90")} />
      </button>
      {!collapsed && (
        <div>
          {tiles.length > 0 && (
            <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 p-3">
              {tiles.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  disabled={t.value === 0}
                  aria-pressed={activeTile === t.key}
                  onClick={() => onTile(activeTile === t.key ? null : t.key)}
                  className={cn(
                    "rounded-lg px-2.5 py-2 text-xs text-left transition-shadow",
                    t.value > 0 ? cn(TILE_TONE[t.tone], "hover:ring-1 hover:ring-current cursor-pointer") : "bg-muted/30 text-muted-foreground cursor-default",
                    activeTile === t.key && "ring-2 ring-current",
                  )}
                >
                  <div className="text-xl font-medium leading-tight">{t.value}</div>
                  <div>{t.label}</div>
                  {t.detail && t.value > 0 && <div className="text-[11px] opacity-80 truncate">{t.detail}</div>}
                </button>
              ))}
            </div>
            {activeTile && (
              <div className="flex items-center gap-2 px-3 pb-2 text-xs text-muted-foreground">
                <span>Showing {shown ?? 0} ticket{shown === 1 ? "" : "s"} in the list below for “{tiles.find((t) => t.key === activeTile)?.label}”.</span>
                <button type="button" onClick={() => onTile(null)} className="underline hover:text-foreground">Clear</button>
              </div>
            )}
            </>
          )}
          {scopes.length > 1 && (
            <div className="flex gap-1.5 flex-wrap px-3 pb-2">
              {["all", ...scopes].map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setScopeFilter(sc)}
                  className={cn("text-xs rounded-full border px-2.5 py-1", scopeFilter === sc ? "bg-foreground text-background border-foreground" : "hover:bg-muted/40")}
                >
                  {sc === "all" ? "All" : SCOPE_LABEL[sc as FacilityScope] ?? sc}
                </button>
              ))}
            </div>
          )}
          <div>
            {loading ? (
              <div className="px-3 py-3 text-xs text-muted-foreground border-t">Loading…</div>
            ) : visible.length === 0 ? (
              <div className="px-3 py-3 text-xs text-muted-foreground border-t">No recent activity here.</div>
            ) : (
              visible.map((e) => {
                const group = dayGroup(e.created_at);
                const header = group !== lastGroup ? group : null;
                lastGroup = group;
                const d = describeActivity(e);
                const isTask = e.issue?.task_type === "delegated_task";
                return (
                  <div key={e.id}>
                    {header && <div className="px-3 py-1 text-[11px] text-muted-foreground bg-muted/20 border-t">{header}</div>}
                    <Link
                      href={`/facility/issues/${e.issue_id}`}
                      className={cn("block px-3 py-2 border-t hover:bg-muted/20 transition-colors", isTask && "bg-teal-50/60")}
                      onClick={() => pushTrailEntry({ href: `/facility/issues/${e.issue_id}`, label: e.issue?.title ?? e.issue?.issue_number ?? "Issue" })}
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="h-6 w-6 rounded-full bg-[#015E65]/15 text-[#015E65] flex items-center justify-center text-[10px] font-semibold shrink-0 mt-0.5">
                          {getInitials(e.issue?.assignee?.full_name ?? e.actor_label ?? "?")}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate">
                            <span className="text-muted-foreground font-normal">{e.issue?.issue_number} · </span>
                            {e.issue?.title ?? "Ticket"}
                            {d.tag && <span className={cn("ml-2 text-[11px] font-normal rounded-full px-2 py-0.5", TAG_TONE[d.tag.tone])}>{d.tag.label}</span>}
                          </p>
                          <p className="text-xs text-muted-foreground truncate">
                            {[e.issue?.location?.name, d.text].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <span className="text-[11px] text-muted-foreground shrink-0">{timeAgo(e.created_at)}</span>
                      </div>
                    </Link>
                  </div>
                );
              })
            )}
          </div>
          {weekly && weekly.resolved > 0 && (
            <div className="px-3 py-2 border-t bg-muted/20 text-[11px] text-muted-foreground text-center">
              This week: {weekly.resolved} resolved · {weekly.on_time} on time
              {weekly.avg_hours != null && <> · avg {weekly.avg_hours}h</>}
              {attention && <> · {attention.reopened_week} reopened</>}
              {weekly.busiest && <> · busiest: {weekly.busiest.name} ({weekly.busiest.count})</>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Chip({ active, onClick, children }: {
  active: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "min-h-[44px] px-3 py-1 text-xs rounded-full border inline-flex items-center",
        active ? "bg-[#015E65] text-white border-[#015E65]" : "bg-background hover:bg-muted/40",
      )}
    >
      {children}
    </button>
  );
}

type TatBarStatus = "on_track" | "at_risk" | "overdue";

const TAT_BAR_TRACK: Record<TatBarStatus, string> = {
  on_track: "bg-emerald-100",
  at_risk: "bg-amber-100",
  overdue: "bg-red-200",
};
const TAT_BAR_FILL: Record<TatBarStatus, string> = {
  on_track: "bg-emerald-500",
  at_risk: "bg-amber-500",
  overdue: "bg-red-600",
};

/**
 * Time-elapsed bar toward the TAT deadline, clocked from creation. Returns
 * duration/delay in seconds for the shared `.tat-bar-fill` CSS animation
 * (see globals.css) rather than a live-computed width — the browser
 * interpolates continuously with zero JS ticking. `status` is a one-time
 * snapshot (on_track/at_risk/overdue) used only for the bar/track color,
 * refreshed whenever the list itself refetches — same cadence every other
 * time-based label on this page already uses.
 */
function computeTatBar(issue: FacilityIssue): { status: TatBarStatus; durationSec: number; delaySec: number } | null {
  if (!issue.sla_target_at) return null;
  const start = new Date(issue.created_at).getTime();
  const end = new Date(issue.sla_target_at).getTime();
  const now = Date.now();
  const total = Math.max(end - start, 1000);
  const elapsed = now - start;
  const remaining = end - now;
  const status: TatBarStatus = remaining <= 0 ? "overdue" : remaining <= 60 * 60 * 1000 ? "at_risk" : "on_track";
  return { status, durationSec: total / 1000, delaySec: -(elapsed / 1000) };
}

type SpendFilter = "waiting_me" | "awaiting_approval" | "approved" | "sent_back" | "to_repay" | "paid" | "none";

const SPEND_FILTERS: { key: SpendFilter; label: string }[] = [
  { key: "waiting_me", label: "Waiting on me" },
  { key: "awaiting_approval", label: "Awaiting approval" },
  { key: "approved", label: "Approved" },
  { key: "sent_back", label: "Rejected" },
  { key: "to_repay", label: "To be repaid" },
  { key: "paid", label: "Paid" },
  { key: "none", label: "No spend" },
];

function matchesSpendFilter(spend: TaskSpendSummary | undefined, filter: SpendFilter): boolean {
  if (filter === "none") return !spend;
  if (!spend) return false;
  return filter === "waiting_me" ? spend.waitingOnViewer : spend.buckets.includes(filter);
}

function IssueCard({ issue, spend }: { issue: FacilityIssue; spend?: TaskSpendSummary }) {
  const sla = issue.sla_target_at;
  const isOpen = ACTIVE_STATUSES.has(issue.status);
  const isUnowned = !issue.assigned_to && (issue.status === "new" || issue.status === "reopened");
  const claimOverdue = isUnowned && issue.claim_sla_breached;
  const isTask = issue.task_type === "delegated_task";
  const tatBar = isOpen ? computeTatBar(issue) : null;
  const breached = tatBar?.status === "overdue";

  return (
    <Link
      href={`/facility/issues/${issue.id}`}
      className={cn(
        "block hover:shadow-sm transition-colors rounded-lg overflow-hidden",
        isTask
          ? "bg-teal-100 border-2 border-teal-400 hover:border-teal-500"
          : "bg-card border hover:bg-muted/20 hover:border-foreground/20",
        breached && (isTask ? "border-red-500" : "bg-red-50 border-red-300"),
        claimOverdue && !isTask && !breached && "border-amber-300",
      )}
      onClick={() => pushTrailEntry({ href: `/facility/issues/${issue.id}`, label: issue.title })}
    >
      {tatBar && (
        <div className={cn("h-[3px] w-full", TAT_BAR_TRACK[tatBar.status])}>
          <div
            className={cn("tat-bar-fill h-full", TAT_BAR_FILL[tatBar.status])}
            style={{ animationDuration: `${tatBar.durationSec}s`, animationDelay: `${tatBar.delaySec}s` }}
          />
        </div>
      )}
      <div className="flex items-start gap-3 p-3">
        <span className={cn("mt-1 h-2.5 w-2.5 rounded-full shrink-0", PRIORITY_STYLES[issue.priority].dot)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <code className={cn("text-xs font-mono", isTask ? "text-teal-800" : "text-muted-foreground")}>{issue.issue_number}</code>
            {isTask ? (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white text-teal-800 font-semibold inline-flex items-center gap-0.5">
                <UserPlus className="h-2.5 w-2.5" /> Task
              </span>
            ) : (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full ring-1 bg-slate-50 text-slate-700 ring-slate-200 inline-flex items-center gap-0.5">
                <Wrench className="h-2.5 w-2.5" /> Work Order
              </span>
            )}
            {isUnowned && (
              <span className={cn(
                "text-[10px] px-1.5 py-0.5 rounded-full ring-1 font-medium",
                claimOverdue ? "bg-red-50 text-red-700 ring-red-200" : "bg-amber-50 text-amber-700 ring-amber-200",
              )}>
                {claimOverdue ? "Claim overdue" : "Unclaimed"}
              </span>
            )}
            {!isUnowned && (
              <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full ring-1", STATUS_STYLES[issue.status].chip)}>
                {STATUS_STYLES[issue.status].label}
              </span>
            )}
            {issue.sla_breached && isOpen && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 ring-1 ring-red-200 inline-flex items-center">
                <AlertTriangle className="h-2.5 w-2.5 mr-0.5" /> TAT Breached
              </span>
            )}
            {issue.kpi_points != null && (
              <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full ring-1 font-medium", kpiPointsStyle(issue.kpi_points).className)}>
                {kpiPointsStyle(issue.kpi_points).label}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <div className={cn("text-sm font-medium truncate min-w-0", isTask && "text-teal-950")}>{issue.title}</div>
            <LifecycleStepper status={issue.status} inline />
          </div>
          {spend && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full font-medium", SPEND_TONE_CLASSES[spend.tone])}>
                {spend.label}{spend.extra > 0 ? ` +${spend.extra} more` : ""}
              </span>
              {spend.waitingOn && (
                <span className="text-[11px] text-muted-foreground">
                  Waiting on {spend.waitingOnViewer ? "you" : spend.waitingOn}
                </span>
              )}
            </div>
          )}
          <div className={cn("text-xs mt-1 flex flex-wrap gap-2", isTask ? "text-teal-700" : "text-muted-foreground")}>
            <span>{issue.location?.name ?? "—"}</span>
            {issue.category?.name && <><span>·</span><span>{issue.category.name}</span></>}
            <span>·</span>
            <span>{timeAgo(issue.created_at)}</span>
            {isOpen && sla && (
              <>
                <span>·</span>
                <span className={issue.sla_breached ? "text-red-600 font-medium" : ""}>TAT {timeUntil(sla)}</span>
              </>
            )}
            {isUnowned && issue.claim_sla_target_at && (
              <>
                <span>·</span>
                <span className={cn("font-medium", claimOverdue ? "text-red-600" : "text-amber-600")}>
                  {timeUntil(issue.claim_sla_target_at)}
                </span>
              </>
            )}
          </div>
        </div>
        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 self-center" />
      </div>
    </Link>
  );
}

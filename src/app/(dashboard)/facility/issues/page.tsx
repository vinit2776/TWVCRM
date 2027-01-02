"use client";

/**
 * Facility Issues — list page (mobile-first; card grid on every breakpoint).
 *
 * Opens on the open tickets, in the order they need attention: raised today,
 * urgent, due soon, recently late, later, then old (folded). Every open ticket
 * is loaded however old; finished ones are the newest few, with more on demand.
 * Grouping rules: src/lib/facility-list.ts.
 *
 * Top-right action: Work Order → opens FacilityReportWizard.
 */

import { SPEND_TONE_CLASSES } from "@/components/facility/task-spend-card";
import { useTaskSpendSummary, type TaskSpendSummary } from "@/hooks/use-task-spend-summary";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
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
import {
  OLD_AFTER_DAYS, TEAMS, dueState, isDueToday, isHighPriority, isOpenTicket, isPastTarget,
  isRaisedToday, sectionTickets, sortByDue, teamOf, type TeamKey,
} from "@/lib/facility-list";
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
const CLOSED_STEP = 100;
const CLOSED_MAX = 500;

type Tile = "today" | "high" | "due_today" | "past" | "unclaimed" | "reopened";

const TILES: { key: Tile; label: string; match: (i: FacilityIssue, now: number) => boolean }[] = [
  { key: "today", label: "Raised today", match: (i, now) => isRaisedToday(i, now) },
  { key: "high", label: "High priority", match: (i) => isOpenTicket(i) && isHighPriority(i) },
  { key: "due_today", label: "Due today", match: (i, now) => isDueToday(i, now) },
  { key: "past", label: "Past target", match: (i, now) => isPastTarget(i, now) },
  { key: "unclaimed", label: "Unclaimed", match: (i) => isOpenTicket(i) && !i.assigned_to },
  { key: "reopened", label: "Reopened", match: (i) => i.status === "reopened" },
];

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
  const [onlyMine, setOnlyMine] = useState(false);
  const [onlyReportedByMe, setOnlyReportedByMe] = useState(false);
  const [onlyUnowned, setOnlyUnowned] = useState(false);
  const [slaBreached, setSlaBreached] = useState(false);
  const [assignedToFilter, setAssignedToFilter] = useState(() => searchParams.get("assigned_to") ?? "");
  const [view, setView] = useState<"open" | "closed">("open");
  const [sort, setSort] = useState<"now" | "due" | "person">("now");
  const [team, setTeam] = useState<TeamKey | "">("");
  const [tile, setTile] = useState<Tile | null>(null);
  const [showOld, setShowOld] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [closedLimit, setClosedLimit] = useState(CLOSED_STEP);
  const [searchHits, setSearchHits] = useState<FacilityIssue[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const requestNo = useRef(0);
  const [spendFilter, setSpendFilter] = useState<SpendFilter | null>(null);
  const { summary: spend } = useTaskSpendSummary();
  const [filtersOpen, setFiltersOpen] = useState(() => !!searchParams.get("assigned_to"));

  const filterParams = () => {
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
    }
    return params;
  };

  const load = async (params: URLSearchParams): Promise<FacilityIssue[]> => {
    const res = await fetch(`/api/facility/issues?${params.toString()}`);
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Failed to load tasks");
    return json.data || [];
  };

  const fetchData = async () => {
    const request = ++requestNo.current;
    setLoading(true);
    const params = filterParams();
    // Every open ticket, however old; finished ones newest first, `closedLimit` of them.
    params.set("all_open", "true");
    params.set("limit", String(statusFilters.length > 0 || onlyUnowned ? CLOSED_MAX : closedLimit));
    try {
      const rows = await load(params);
      if (request !== requestNo.current) return;
      setIssues(rows);
      setNow(Date.now());
    } catch (e) {
      if (request !== requestNo.current) return;
      toast.error(e instanceof Error ? e.message : "Failed to load tasks");
      setIssues([]);
    } finally {
      if (request === requestNo.current) setLoading(false);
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
  }, [priority, locationId, slaBreached, onlyMine, onlyReportedByMe, onlyUnowned, statusFilters, closedLimit]);

  // Search also asks the server, which covers comments and finished tickets
  // older than the ones loaded.
  useEffect(() => {
    const q = search.trim();
    let stale = false;
    const timer = setTimeout(() => {
      if (!q) { setSearchHits([]); return; }
      const params = filterParams();
      params.set("search", q);
      params.set("limit", String(CLOSED_MAX));
      load(params).then((rows) => { if (!stale) setSearchHits(rows); }).catch(() => { if (!stale) setSearchHits([]); });
    }, 350);
    return () => { stale = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, priority, locationId, slaBreached, onlyMine, onlyReportedByMe, onlyUnowned, statusFilters]);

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

  // Everything the person, spend and search filters leave, before team and tile.
  const scoped = useMemo(() => {
    let result = issues;
    const q = search.trim().toLowerCase();
    if (q) {
      const local = issues.filter((i) =>
        i.title.toLowerCase().includes(q) ||
        i.issue_number.toLowerCase().includes(q) ||
        (i.description ?? "").toLowerCase().includes(q) ||
        (i.location?.name ?? "").toLowerCase().includes(q) ||
        (i.assignee?.full_name ?? "").toLowerCase().includes(q)
      );
      const seen = new Set(local.map((i) => i.id));
      result = [...local, ...searchHits.filter((i) => !seen.has(i.id))];
    }
    if (assignedToFilter) {
      result = result.filter((i) => i.assigned_to === assignedToFilter);
    }
    if (spendFilter && spend) {
      result = result.filter((i) => matchesSpendFilter(spend[i.id], spendFilter));
    }
    return result;
  }, [issues, searchHits, search, assignedToFilter, spend, spendFilter]);

  // The counts at the top ignore the search box, but follow the team.
  const teamIssues = useMemo(() => (team ? issues.filter((i) => teamOf(i) === team) : issues), [issues, team]);

  const teamScoped = useMemo(() => (team ? scoped.filter((i) => teamOf(i) === team) : scoped), [scoped, team]);

  const filtered = useMemo(() => {
    let result = teamScoped;
    const match = tile ? TILES.find((t) => t.key === tile)?.match : undefined;
    if (match) result = result.filter((i) => match(i, now));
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
  }, [teamScoped, tile, now, onlyUnowned]);

  // A narrowed list is shown flat, so nothing matching hides inside a section.
  const flat = !!(search.trim() || tile || spendFilter || statusFilters.length > 0 || onlyUnowned);
  const openRows = useMemo(() => filtered.filter(isOpenTicket), [filtered]);
  const closedRows = useMemo(
    () => filtered
      .filter((i) => !isOpenTicket(i))
      .sort((a, b) => (b.resolved_at ?? b.closed_at ?? b.created_at).localeCompare(a.resolved_at ?? a.closed_at ?? a.created_at)),
    [filtered],
  );
  const sections = useMemo(() => sectionTickets(filtered, now), [filtered, now]);
  const hasMoreClosed = issues.filter((i) => !isOpenTicket(i)).length >= closedLimit && closedLimit < CLOSED_MAX;

  const activeFilters = [onlyUnowned, onlyMine, onlyReportedByMe, slaBreached, spendFilter, priority, locationId, assignedToFilter]
    .filter(Boolean).length + statusFilters.length;
  const clearFilters = () => {
    setOnlyUnowned(false); setOnlyMine(false); setOnlyReportedByMe(false); setSlaBreached(false);
    setSpendFilter(null); setStatusFilters([]); setPriority(""); setLocationId(""); setAssignedToFilter("");
  };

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
          <p className="hidden sm:block text-xs md:text-sm text-muted-foreground">
            Every open ticket, the ones needing attention first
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

      {/* ───── Counts ─────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        {TILES.map((t) => {
          const value = teamIssues.filter((i) => t.match(i, now)).length;
          return (
            <button
              key={t.key}
              type="button"
              aria-pressed={tile === t.key}
              onClick={() => setTile((cur) => (cur === t.key ? null : t.key))}
              className={cn("rounded-lg border px-2.5 py-2 text-left hover:bg-muted/30", tile === t.key && "ring-2 ring-[#015E65]")}
            >
              <div className={cn("text-xl sm:text-2xl font-semibold leading-tight", t.key === "past" && value > 0 && "text-red-700")}>{value}</div>
              <div className="text-[11px] text-muted-foreground">{t.label}</div>
            </button>
          );
        })}
      </div>

      <div className="flex gap-1.5">
        {(["open", "closed"] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => { setView(v); setTile(null); }}
            className={cn("min-h-[40px] px-4 text-sm font-medium rounded-md border", view === v && !flat ? "bg-foreground text-background border-foreground" : "bg-background")}
          >
            {v === "open" ? `Open (${teamIssues.filter(isOpenTicket).length})` : "Closed"}
          </button>
        ))}
      </div>

      {/* ───── Search, order, filters, activity ───────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, number, location, person, comments…"
            className="pl-9"
          />
        </div>
        {view === "open" && (
          <select
            aria-label="Order"
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            className="h-9 px-2 rounded-md border bg-background text-sm"
          >
            <option value="now">Needs attention first</option>
            <option value="due">Oldest overdue first</option>
            <option value="person">Group by person</option>
          </select>
        )}
        <Button variant={filtersOpen ? "default" : "outline"} size="sm" onClick={() => setFiltersOpen((v) => !v)}>
          <Filter className="h-4 w-4 mr-1" /> Filters{activeFilters > 0 && ` (${activeFilters})`}
        </Button>
        <Button variant={showActivity ? "default" : "outline"} size="sm" onClick={() => setShowActivity((v) => !v)}>
          Activity
        </Button>
        {activeFilters > 0 && (
          <button
            type="button"
            onClick={clearFilters}
            className="px-2 py-1 text-xs rounded-full border border-dashed text-muted-foreground hover:bg-muted/40 inline-flex items-center"
          >
            <X className="h-3 w-3 mr-1" /> Clear
          </button>
        )}
      </div>

      {showActivity && <ActivityFeed />}

      <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap">
        <span className="text-xs text-muted-foreground mr-1">Team</span>
        <Chip active={!team} onClick={() => setTeam("")}>All</Chip>
        {TEAMS.map((t) => {
          const count = scoped.filter((i) => isOpenTicket(i) && teamOf(i) === t.key).length;
          if (t.key === "others" && count === 0 && team !== "others") return null;
          return (
            <Chip key={t.key} active={team === t.key} onClick={() => setTeam((cur) => (cur === t.key ? "" : t.key))}>
              {t.label} ({count})
            </Chip>
          );
        })}
      </div>

      {/* ───── Filter drawer ───────────────────────────────────────────────── */}
      {filtersOpen && (
        <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
          <div>
            <div className="text-xs font-medium mb-1.5">Show</div>
            <div className="flex flex-wrap gap-1.5">
              <Chip active={onlyUnowned} onClick={() => { setOnlyUnowned((v) => !v); setOnlyMine(false); setAssignedToFilter(""); setStatusFilters([]); }}>Unclaimed</Chip>
              <Chip active={onlyMine} onClick={() => { setOnlyMine((v) => !v); setOnlyUnowned(false); setAssignedToFilter(""); }}>Mine</Chip>
              {/* Deliberately does NOT clear onlyUnowned, unlike the Mine chip above.
                  Mine and Unclaimed both write `assigned_to`, so they are genuinely
                  exclusive; this one writes `reported_by`, which composes with either. */}
              <Chip active={onlyReportedByMe} onClick={() => setOnlyReportedByMe((v) => !v)}>Created by me</Chip>
              <Chip active={slaBreached} onClick={() => setSlaBreached((v) => !v)}>
                <AlertTriangle className="h-3 w-3 mr-1 inline" /> Overdue <span className="opacity-70 ml-0.5">(TAT)</span>
              </Chip>
            </div>
          </div>

          {spend && (
            <div>
              <div className="text-xs font-medium mb-1.5">Spend</div>
              <div className="flex flex-wrap gap-1.5">
                {SPEND_FILTERS.map((f) => (
                  <Chip key={f.key} active={spendFilter === f.key} onClick={() => setSpendFilter((cur) => (cur === f.key ? null : f.key))}>
                    {f.label}
                  </Chip>
                ))}
              </div>
            </div>
          )}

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

      {/* ───── Issue list ──────────────────────────────────────────────────── */}
      {loading ? (
        <div className="text-sm text-muted-foreground py-12 text-center">Loading issues…</div>
      ) : (flat ? filtered : view === "closed" ? closedRows : sort === "person" ? filtered : openRows).length === 0 && !(view === "open" && sort === "now" && sections.today.length > 0) ? (
        <div className="text-sm text-muted-foreground py-12 text-center">
          <Wifi className="h-10 w-10 mx-auto opacity-30 mb-3" />
          No issues match these filters.
        </div>
      ) : flat ? (
        <Cards issues={filtered} spend={spend} now={now} />
      ) : view === "closed" ? (
        <div className="space-y-3">
          <Cards issues={closedRows} spend={spend} now={now} />
          {hasMoreClosed && (
            <div className="text-center">
              <Button variant="outline" size="sm" onClick={() => setClosedLimit((n) => Math.min(n + CLOSED_STEP, CLOSED_MAX))}>
                Show older closed tickets
              </Button>
            </div>
          )}
        </div>
      ) : sort === "due" ? (
        <Cards issues={sortByDue(openRows)} spend={spend} now={now} />
      ) : sort === "now" ? (
        <div className="space-y-4">
          {sections.today.length > 0 && (
            <Section title="Raised today" count={sections.today.length}>
              <div className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs text-muted-foreground mb-3">
                {sections.today.filter(isOpenTicket).length} still open · {sections.today.filter((i) => !isOpenTicket(i)).length} finished
                <button type="button" onClick={() => setTile("today")} className="underline hover:text-foreground">See all</button>
              </div>
              <Cards issues={sections.today.filter(isOpenTicket)} spend={spend} now={now} />
            </Section>
          )}
          {([
            ["Urgent: high priority", sections.urgent],
            ["Due today and next few days", sections.soon],
            [`Recently late (${OLD_AFTER_DAYS} days or less)`, sections.recentlyLate],
            ["Later", sections.later],
          ] as const).map(([title, rows]) => rows.length > 0 && (
            <Section key={title} title={title} count={rows.length}>
              <Cards issues={rows} spend={spend} now={now} />
            </Section>
          ))}
          {sections.old.length > 0 && (
            <Section title="Old tickets" count={sections.old.length}>
              <button
                type="button"
                aria-expanded={showOld}
                onClick={() => setShowOld((v) => !v)}
                className="w-full flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-sm hover:bg-muted/30 mb-3"
              >
                <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", !showOld && "-rotate-90")} />
                <span>
                  <b>{sections.old.length}</b> more than {OLD_AFTER_DAYS} days late
                  {sections.old.some(isHighPriority) && (
                    <span className="font-semibold text-red-700">, {sections.old.filter(isHighPriority).length} high priority</span>
                  )}
                </span>
              </button>
              {showOld && <Cards issues={sections.old} spend={spend} now={now} />}
            </Section>
          )}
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
                        <IssueCard key={i.id} issue={i} spend={spend?.[i.id]} now={now} />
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

// Recent activity, one row per ticket, and a weekly roll-up. Opened from the
// Activity button; independent of the filters on the list.
function ActivityFeed() {
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [reopened, setReopened] = useState<number | null>(null);
  const [weekly, setWeekly] = useState<ActivityWeekly | null>(null);
  const [loading, setLoading] = useState(true);
  const [scopeFilter, setScopeFilter] = useState<string>("all");

  useEffect(() => {
    fetch("/api/facility/issues/activity")
      .then((r) => r.json())
      .then((j) => { setRows(j.data ?? []); setReopened(j.attention?.reopened_week ?? null); setWeekly(j.weekly ?? null); })
      .finally(() => setLoading(false));
  }, []);

  const scopes = [...new Set(rows.map((r) => r.issue?.scope).filter((x): x is string => !!x))];
  const visible = scopeFilter === "all" ? rows : rows.filter((r) => r.issue?.scope === scopeFilter);

  let lastGroup = "";
  return (
    <div className="rounded-lg border overflow-hidden">
      {scopes.length > 1 && (
        <div className="flex gap-1.5 flex-wrap px-3 py-2">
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
          {reopened != null && <> · {reopened} reopened</>}
          {weekly.busiest && <> · busiest: {weekly.busiest.name} ({weekly.busiest.count})</>}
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
        "min-h-[44px] shrink-0 whitespace-nowrap px-3 py-1 text-xs rounded-full border inline-flex items-center justify-center",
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

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">{title} · {count}</h2>
      {children}
    </section>
  );
}

function Cards({ issues, spend, now }: { issues: FacilityIssue[]; spend?: Record<string, TaskSpendSummary> | null; now: number }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {issues.map((i) => <IssueCard key={i.id} issue={i} spend={spend?.[i.id]} now={now} />)}
    </div>
  );
}

function DueCount({ issue, now }: { issue: FacilityIssue; now: number }) {
  const due = dueState(issue, now);
  if (due.kind === "none") return null;
  const late = due.kind === "late";
  const tone = late ? "text-red-700" : "text-muted-foreground";
  const big = due.days > 0;
  return (
    <div className={cn("shrink-0 self-center text-right max-w-[84px]", tone)}>
      {big && <div className="text-2xl font-extrabold leading-none">{due.days}</div>}
      <div className="text-[10px] font-semibold leading-tight mt-0.5">
        {big
          ? late ? `day${due.days === 1 ? "" : "s"} past target` : `day${due.days === 1 ? "" : "s"} left`
          : late ? "Past target today" : `Due today, ${timeUntil(issue.sla_target_at!)}`}
      </div>
    </div>
  );
}

function IssueCard({ issue, spend, now }: { issue: FacilityIssue; spend?: TaskSpendSummary; now: number }) {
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
            {isHighPriority(issue) && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-800 font-bold">
                {PRIORITY_STYLES[issue.priority].label}
              </span>
            )}
            {issue.kpi_points != null && (
              <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full ring-1 font-medium", kpiPointsStyle(issue.kpi_points).className)}>
                {kpiPointsStyle(issue.kpi_points).label}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <div className={cn("text-sm font-medium line-clamp-2 sm:line-clamp-1 min-w-0", isTask && "text-teal-950")}>{issue.title}</div>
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
        {isOpen && <DueCount issue={issue} now={now} />}
        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 self-center" />
      </div>
    </Link>
  );
}

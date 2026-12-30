"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  Search,
  Users,
  Wallet,
  ScrollText,
  CalendarClock,
  IndianRupee,
  CheckSquare,
  FileText,
  Receipt,
  LayoutDashboard,
  Activity,
  GitBranch,
  FolderOpen,
  UserPlus,
  Settings,
  HelpCircle,
  LifeBuoy,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  SEARCH_SECTIONS, SEARCH_SECTION_LABELS, type SearchGroups, type SearchSection,
} from "@/lib/global-search";

interface SearchResult {
  id: string;
  label: string;
  description?: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  category: string;
}

const SECTION_ICONS: Record<SearchSection, SearchResult["icon"]> = {
  leads: Users,
  deposits: Wallet,
  proposals: FileText,
  contracts: ScrollText,
  bookings: CalendarClock,
  billing: IndianRupee,
  proforma: Receipt,
};

const CATEGORY_ORDER = ["Pages", "Actions", ...SEARCH_SECTIONS.map((s) => SEARCH_SECTION_LABELS[s])];

const QUICK_LINKS: SearchResult[] = [
  { id: "dashboard", label: "Dashboard", href: "/dashboard", icon: LayoutDashboard, category: "Pages" },
  { id: "leads", label: "Leads", href: "/leads", icon: Users, category: "Pages" },
  { id: "pipeline", label: "Pipeline", href: "/pipeline", icon: GitBranch, category: "Pages" },
  { id: "activities", label: "Activities", href: "/activities", icon: Activity, category: "Pages" },
  { id: "tasks", label: "Tasks", href: "/tasks", icon: CheckSquare, category: "Pages" },
  { id: "proposals", label: "Proposals", href: "/proposals", icon: FileText, category: "Pages" },
  { id: "invoices", label: "Invoices", href: "/invoices", icon: Receipt, category: "Pages" },
  { id: "documents", label: "Documents", href: "/documents", icon: FolderOpen, category: "Pages" },
  { id: "team", label: "Team", href: "/team", icon: UserPlus, category: "Pages" },
  { id: "settings", label: "Settings", href: "/settings", icon: Settings, category: "Pages" },
  { id: "support", label: "Support Tickets", href: "/support", icon: LifeBuoy, category: "Pages" },
  { id: "help", label: "Help & User Manual", href: "/help", icon: HelpCircle, category: "Pages" },
  { id: "new-lead", label: "Create New Lead", href: "/leads/new", icon: Users, category: "Actions" },
];

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [recordResults, setRecordResults] = useState<SearchResult[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const router = useRouter();
  const pathname = usePathname();

  // Keyboard shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Derived, not state: filtering a 13-item list needs no effect and no extra render.
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return QUICK_LINKS;
    return QUICK_LINKS.filter(
      (item) => item.label.toLowerCase().includes(q) || item.category.toLowerCase().includes(q)
    );
  }, [query]);

  // Search records across sections. Stale requests are aborted so a slow
  // response for "ab" can't overwrite the results for "abc".
  useEffect(() => {
    const q = query.trim();
    setSelectedIndex(0);
    setSearchFailed(false);
    if (q.length < 2) {
      setRecordResults([]);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    // Drop the previous query's records so they don't linger under a query they don't match.
    setRecordResults([]);
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          setSearchFailed(true);
          return;
        }
        const json: { groups?: SearchGroups; failed?: SearchSection[] } = await res.json();
        setSearchFailed(!!json.failed?.length);
        setRecordResults(
          SEARCH_SECTIONS.flatMap((section) =>
            (json.groups?.[section] ?? []).map((hit) => ({
              ...hit,
              id: `${section}-${hit.id}`,
              icon: SECTION_ICONS[section],
              category: SEARCH_SECTION_LABELS[section],
            }))
          )
        );
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setSearchFailed(true);
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const allResults = useMemo(() => [...results, ...recordResults], [results, recordResults]);

  // Record results arrive after the selection was reset; keep the highlight on a real row.
  const activeIndex = Math.min(selectedIndex, Math.max(allResults.length - 1, 0));

  const handleSelect = useCallback(
    (result: SearchResult) => {
      // These pages read their query string only on first load, so reload when already there.
      const [path, params] = result.href.split("?");
      if (params && path === pathname && path === "/billing") window.location.assign(result.href);
      else router.push(result.href);
      setOpen(false);
      setQuery("");
    },
    [router, pathname]
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex(Math.min(activeIndex + 1, allResults.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex(Math.max(activeIndex - 1, 0));
    } else if (e.key === "Enter" && allResults[activeIndex]) {
      handleSelect(allResults[activeIndex]);
    }
  };

  if (!open) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-[100] bg-black/50"
        onClick={() => {
          setOpen(false);
          setQuery("");
        }}
      />

      {/* Palette */}
      <div className="fixed inset-x-0 top-[15%] z-[101] mx-auto w-full max-w-xl px-4">
        <div className="rounded-xl border bg-background shadow-2xl overflow-hidden">
          {/* Search input */}
          <div className="flex items-center gap-3 border-b px-4 py-3">
            <Search className="h-5 w-5 text-muted-foreground shrink-0" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Search name, company, phone or document number..."
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            <kbd className="hidden sm:inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground">
              ESC
            </kbd>
          </div>

          {/* Results */}
          <div className="max-h-[60vh] overflow-y-auto p-2">
            {allResults.length === 0 && !searching && !searchFailed ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No results found.
              </p>
            ) : (
              <>
                {/* Group by category */}
                {CATEGORY_ORDER.map((category) => {
                  const items = allResults.filter((r) => r.category === category);
                  if (items.length === 0) return null;
                  return (
                    <div key={category}>
                      <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                        {category}
                      </p>
                      {items.map((result) => {
                        const index = allResults.indexOf(result);
                        return (
                          <button
                            key={result.id}
                            ref={index === activeIndex ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                            onClick={() => handleSelect(result)}
                            className={cn(
                              "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
                              index === activeIndex
                                ? "bg-accent text-accent-foreground"
                                : "hover:bg-muted"
                            )}
                          >
                            <result.icon
                              className={cn("h-4 w-4 shrink-0", index !== activeIndex && "text-muted-foreground")}
                            />
                            <div className="min-w-0 flex-1 text-left">
                              <span className="block">{result.label}</span>
                              {result.description && (
                                <span
                                  className={cn("block text-xs", index !== activeIndex && "text-muted-foreground")}
                                >
                                  {result.description}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
                {searchFailed && (
                  <p className="py-2 text-center text-xs text-amber-700">
                    Some results could not be loaded.
                  </p>
                )}
                {searching && (
                  <p className="py-2 text-center text-xs text-muted-foreground">
                    Searching...
                  </p>
                )}
              </>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t px-4 py-2">
            <span className="text-xs text-muted-foreground">Navigate with arrow keys</span>
            <span className="text-xs text-muted-foreground">
              <kbd className="rounded border px-1 py-0.5 text-[10px]">Enter</kbd> to select
            </span>
          </div>
        </div>
      </div>
    </>
  );
}

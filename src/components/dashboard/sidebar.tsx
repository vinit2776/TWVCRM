"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useCurrentUser } from "@/providers/current-user-provider";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Users,
  GitBranch,
  Activity,
  CheckSquare,
  FileText,
  Receipt,
  UserPlus,
  Settings,
  ClipboardList,
  ScrollText,
  Wifi,
  IndianRupee,
  MapPin,
  CalendarClock,
  Calculator,
  Server,
  RefreshCw,
  HelpCircle,
  LifeBuoy,
  X,
  Building2,
  Handshake,
  Briefcase,
  ChevronDown,
  ShoppingCart,
  ClipboardList as ClipboardListIcon,
  Package,
  Receipt as ReceiptIcon,
  Truck,
  Archive,
  TicketCheck,
  Ticket,
  Banknote,
  TrendingUp,
  DoorOpen,
  Search,
  Warehouse,
  ArrowLeftRight,
  ShieldCheck,
  UtensilsCrossed,
  BarChart3 as BarChart3Icon,
  UsersRound,
  Wrench,
  Fingerprint,
  MailX,
  Landmark,
  Wallet,
  CalendarCheck,
  FileSpreadsheet,
  BadgeIndianRupee,
  ClipboardCheck,
  Flame,
  Flag,
  Hourglass,
  Inbox,
  Zap,
  MessageCircleQuestion,
  MessageCircle,
  Scale,
  LogOut,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { activeHref } from "@/lib/nav-active";
import { useUiStore } from "@/stores/ui-store";
import { useSidebarBadges, type SidebarBadgeKey } from "@/hooks/use-sidebar-badges";

type NavItem = {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: string[] | null; // null = visible to all roles
  /** Shows a count pill when the matching number is above zero. */
  badge?: SidebarBadgeKey;
};

type BadgeCounts = Partial<Record<SidebarBadgeKey, number>>;

function CountPill({ count, label }: { count: number; label: string }) {
  if (count <= 0) return null;
  return (
    <span
      className="ml-auto shrink-0 rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
      title={label}
      aria-label={label}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

const BADGE_LABELS: Record<SidebarBadgeKey, (n: number) => string> = {
  queries_awaiting: (n) => `${n} ${n === 1 ? "query" : "queries"} waiting on you`,
  payments_to_verify: (n) => `${n} reported ${n === 1 ? "payment" : "payments"} to verify`,
  approvals_waiting: (n) => `${n} ${n === 1 ? "approval" : "approvals"} waiting for you`,
  exits_waiting: (n) => `${n} ${n === 1 ? "exit step" : "exit steps"} waiting on you`,
};

type NavSection = {
  key: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  items: NavItem[];
};

// Roles that existed before the accounts/fms additions — used as a shorthand below.
const LEGACY_ROLES = ["admin", "manager", "sales_rep", "floor_manager", "viewer"];

// Operations menu (Bookings, Spaces, Packages, Vouchers): all active roles.
const OPERATIONS_ROLES = ["admin", "manager", "sales_rep", "floor_manager", "accounts", "fms", "office_admin", "coordinator", "viewer"];

// Top-level items — always visible, never grouped
const topNavItems: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, roles: null },
  { href: "/analytics", label: "Analytics", icon: BarChart3Icon, roles: ["admin"] },
  { href: "/my-tickets", label: "My Tickets", icon: Ticket, roles: null },
  { href: "/approvals", label: "Approvals", icon: ClipboardCheck, roles: ["admin", "manager", "sales_rep"], badge: "approvals_waiting" },
  // Queries sits here rather than under Finance because it spans modules —
  // a thread can hang off a statement, a vendor bill, a contract or a PO.
  // Roles mirror ANY_QUERY_ROLE in src/lib/queries/registry.ts.
  {
    href: "/queries",
    label: "Queries",
    icon: MessageCircleQuestion,
    roles: ["admin", "manager", "sales_rep", "floor_manager", "accounts", "office_admin", "viewer"],
    badge: "queries_awaiting",
  },
];

// Collapsible sections
const navSections: NavSection[] = [
  {
    key: "sales",
    label: "Sales",
    icon: TrendingUp,
    items: [
      { href: "/leads",      label: "Leads",      icon: Users,       roles: [...LEGACY_ROLES, "accounts", "coordinator"] },
      { href: "/pipeline",   label: "Pipeline",    icon: GitBranch,   roles: [...LEGACY_ROLES, "coordinator"] },
      { href: "/activities", label: "Activities",  icon: Activity,    roles: [...LEGACY_ROLES, "coordinator"] },
      { href: "/proposals",  label: "Proposals",   icon: FileText,    roles: [...LEGACY_ROLES, "accounts", "coordinator"] },
    ],
  },
  {
    key: "finance",
    label: "Finance",
    icon: IndianRupee,
    items: [
      { href: "/invoices",   label: "Proforma Invoices",       icon: Receipt,     roles: LEGACY_ROLES },
      { href: "/contracts",  label: "Contracts",               icon: ScrollText,  roles: [...LEGACY_ROLES, "accounts"] },
      { href: "/contracts/kyc-pending", label: "KYC Pending",   icon: ShieldCheck, roles: [...LEGACY_ROLES, "accounts"] },
      { href: "/billing",    label: "Billing", icon: IndianRupee, roles: [...LEGACY_ROLES, "accounts"] },
      { href: "/accounting/receivables", label: "Receivables (AR)",  icon: IndianRupee, roles: [...LEGACY_ROLES, "accounts"] },
      // Deliberately narrower than the LEGACY_ROLES shorthand used above — this
      // report is scoped to admin/manager/accounts only, not sales_rep/floor_manager/viewer.
      { href: "/accounting/billing-reconciliation", label: "Billing Reconciliation", icon: FileSpreadsheet, roles: ["admin", "manager", "accounts"] },
      { href: "/accounting/deposit-review", label: "Deposit Review", icon: ShieldCheck, roles: ["admin", "accounts"] },
      { href: "/exits", label: "Exits & refunds", icon: LogOut, roles: ["admin", "manager", "sales_rep", "floor_manager", "accounts"], badge: "exits_waiting" },
      { href: "/accounting", label: "Acc Payables",             icon: Calculator,  roles: [...LEGACY_ROLES, "accounts"] },
      { href: "/accounting/inbox", label: "Tally Inbox",         icon: Inbox,       roles: ["admin", "manager", "accounts", "office_admin"], badge: "payments_to_verify" },
      { href: "/accounting/tally-reconciliation", label: "Tally Reconciliation", icon: Scale, roles: ["admin", "manager", "accounts", "office_admin"] },
      { href: "/finance/gateway-activity", label: "Gateway Activity",   icon: Landmark,    roles: ["admin", "accounts", "viewer"] },
      { href: "/petty-cash",               label: "Petty Cash",          icon: Wallet,      roles: null },
    ],
  },
  {
    key: "rent-management",
    label: "Rent Management",
    icon: Building2,
    items: [
      { href: "/rent-management",           label: "Dashboard",   icon: BarChart3Icon, roles: ["admin"] },
      { href: "/rent-management/leases",    label: "Leases",      icon: ScrollText,    roles: ["admin"] },
      { href: "/rent-management/landlords", label: "Landlords",   icon: Building2,     roles: ["admin"] },
    ],
  },
  {
    key: "operations",
    label: "Operations",
    icon: CalendarClock,
    items: [
      // IT roles manage each contract's vouchers and door access from the detail page.
      { href: "/contracts", label: "Contracts", icon: ScrollText,    roles: [...OPERATIONS_ROLES, "accounts", "it_manager", "it_technician"] },
      { href: "/bookings",  label: "Bookings",  icon: CalendarClock, roles: OPERATIONS_ROLES },
      { href: "/booking-aggregators", label: "Booking Aggregators", icon: Handshake, roles: [...OPERATIONS_ROLES, "accounts"] },
      { href: "/spaces",    label: "Spaces",    icon: DoorOpen,      roles: OPERATIONS_ROLES },
      { href: "/headcount", label: "Headcount", icon: UsersRound,    roles: OPERATIONS_ROLES },
      { href: "/packages",  label: "Packages",  icon: TicketCheck,   roles: OPERATIONS_ROLES },
      { href: "/vouchers",    label: "Vouchers",    icon: Wifi,          roles: [...OPERATIONS_ROLES, "facility_staff", "it_manager", "it_technician"] },
      { href: "/network",     label: "Network",     icon: Server,        roles: ["coordinator", "admin", "manager", "it_manager", "it_technician", "office_admin"] },
      { href: "/attendance",  label: "Attendance",  icon: Fingerprint,   roles: ["admin", "manager", "viewer"] },
      // Launch page for the Attendance Gateway satellite app. Deliberately a
      // separate entry from "Attendance" above, which is this CRM's own unrelated
      // module — the gateway has its own database and its own user accounts.
      { href: "/attendance-gateway", label: "Attendance Gateway", icon: Fingerprint, roles: ["admin", "manager", "office_admin"] },
    ],
  },
  {
    key: "virtual-offices",
    label: "Virtual Offices",
    icon: Building2,
    items: [
      { href: "/aggregators", label: "Aggregators", icon: Handshake, roles: [...LEGACY_ROLES, "coordinator"] },
      { href: "/cases",       label: "Cases",       icon: Briefcase, roles: [...LEGACY_ROLES, "coordinator"] },
      { href: "/aggregators/invoices", label: "VO Invoices", icon: Receipt, roles: ["admin", "manager", "accounts", "sales_rep"] },
    ],
  },
  {
    key: "procurement",
    label: "Procurement",
    icon: ShoppingCart,
    items: [
      { href: "/procurement",              label: "Dashboard",         icon: BarChart3Icon,     roles: ["coordinator", "admin", "manager", "office_admin", "viewer"] },
      { href: "/procurement/requests",    label: "Material Requests", icon: ClipboardListIcon, roles: ["coordinator", "admin", "manager", "office_admin", "viewer"] },
      { href: "/procurement/orders",      label: "Purchase Orders",   icon: Package,           roles: ["coordinator", "admin", "manager", "office_admin", "viewer"] },
      { href: "/procurement/bills",       label: "Vendor Bills",      icon: ReceiptIcon,       roles: ["coordinator", "admin", "manager", "office_admin", "viewer"] },
      { href: "/procurement/payables",    label: "Payables",          icon: IndianRupee,       roles: ["coordinator", "admin", "manager", "office_admin", "viewer"] },
      { href: "/procurement/vendors",     label: "Vendors",           icon: Truck,             roles: ["coordinator", "admin", "manager", "office_admin", "accounts", "viewer"] },
      { href: "/procurement/catalog",     label: "Item Catalog",      icon: Archive,           roles: ["coordinator", "admin", "manager", "office_admin", "viewer"] },
      { href: "/procurement/inventory",   label: "Inventory",         icon: Warehouse,         roles: ["coordinator", "admin", "manager", "office_admin", "floor_manager", "fms", "viewer"] },
      { href: "/procurement/transfers",   label: "Transfers",         icon: ArrowLeftRight,    roles: ["coordinator", "admin", "manager", "office_admin", "floor_manager", "fms", "viewer"] },
      { href: "/procurement/replenishment", label: "Replenishment",   icon: RefreshCw,         roles: ["coordinator", "admin", "manager", "office_admin"] },
      { href: "/procurement/consumption", label: "Consumption",       icon: UtensilsCrossed,   roles: ["coordinator", "admin", "manager", "office_admin", "floor_manager", "fms", "viewer"] },
      { href: "/procurement/electricity",  label: "Electricity Bills", icon: Zap,               roles: ["admin", "manager", "accounts", "office_admin"] },
      { href: "/procurement/verify",       label: "Verify Approval",   icon: ShieldCheck,       roles: ["admin", "manager", "office_admin"] },
    ],
  },
  {
    key: "facility",
    label: "Facility",
    icon: Wrench,
    items: [
      { href: "/facility",               label: "Dashboard",           icon: BarChart3Icon, roles: ["coordinator", "admin", "manager", "it_manager", "it_technician", "fms", "floor_manager", "office_admin", "viewer"] },
      { href: "/procurement/amc",        label: "AMC Contracts",       icon: Wrench,        roles: ["coordinator", "admin", "manager", "office_admin", "floor_manager", "viewer"] },
      { href: "/facility/issues",        label: "Tasks / Work Orders", icon: ClipboardList, roles: null },
      { href: "/facility/my-issues",     label: "My Tasks",            icon: Ticket,        roles: null },
      { href: "/facility/spend",         label: "Task Spend",          icon: ClipboardList, roles: ["admin", "manager", "accounts", "office_admin"] },
      { href: "/facility/assets",        label: "Assets",              icon: Server,        roles: ["coordinator", "admin", "manager", "it_manager", "it_technician", "fms", "viewer", "floor_manager", "office_admin"] },
      { href: "/facility/team-kpi",      label: "Team KPI",            icon: TrendingUp,    roles: ["coordinator", "admin", "manager", "it_manager", "fms", "viewer"] },
      { href: "/facility/settings",      label: "Facility Settings",   icon: Settings,      roles: ["admin", "it_manager", "it_team"] },
      { href: "/admin/employees",        label: "Employees",           icon: UsersRound,    roles: ["admin", "manager", "office_admin", "floor_manager", "fms"] },
      { href: "/admin/cosec-devices",    label: "COSEC Devices",       icon: Fingerprint,   roles: ["admin", "manager", "fms", "it_manager", "it_technician"] },
      { href: "/admin/cosec-access",     label: "Access Enrollments",  icon: ShieldCheck,   roles: ["admin", "manager", "fms", "it_manager", "it_technician"] },
      { href: "/admin/access-profiles",  label: "Access Profiles",     icon: ShieldCheck,   roles: ["admin", "manager", "fms", "it_manager", "it_technician"] },
      { href: "/admin/door-opens",       label: "Door Opens",          icon: DoorOpen,      roles: ["admin", "manager", "it_manager", "it_technician"] },
      { href: "/admin/door-opening",     label: "Door Opening Access", icon: ShieldCheck,   roles: ["admin"] },
      { href: "/admin/access-analytics", label: "Access Analytics",    icon: BarChart3Icon, roles: ["admin", "manager", "fms", "it_manager", "it_technician"] },
      { href: "/admin/live-headcount",   label: "Live Headcount",      icon: Flame,         roles: ["admin", "manager", "fms", "floor_manager", "office_admin"] },
      { href: "/admin/iso-registers",    label: "ISO Registers",       icon: FileText,      roles: ["admin", "manager", "fms", "it_manager", "it_technician"] },
    ],
  },
  {
    key: "payroll",
    label: "HR & Payroll",
    icon: BadgeIndianRupee,
    items: [
      { href: "/payroll/employees",  label: "Salary Setup",    icon: UsersRound,       roles: ["admin", "manager", "accounts", "office_admin"] },
      { href: "/payroll/leaves",     label: "Leave Management", icon: CalendarCheck,   roles: ["admin", "manager", "office_admin"] },
      { href: "/payroll/runs",       label: "Payroll Runs",    icon: FileSpreadsheet,  roles: ["admin", "accounts"] },
      { href: "/payroll/reports",    label: "Reports",         icon: BarChart3Icon,    roles: ["admin", "manager", "accounts"] },
    ],
  },
  {
    key: "admin",
    label: "Admin",
    icon: Settings,
    items: [
      { href: "/locations",                        label: "Locations",              icon: MapPin,        roles: ["admin", "manager", "sales_rep", "fms", "floor_manager", "it_manager"] },
      { href: "/admin/user-locations",             label: "User Locations",          icon: UsersRound,    roles: ["admin", "manager"] },
      { href: "/admin/transfer-billing-policies",  label: "Transfer Billing",        icon: ArrowLeftRight, roles: ["admin"] },
      { href: "/admin/electricity-billing-profiles", label: "Electricity Profiles",  icon: Zap,            roles: ["admin", "manager"] },
      { href: "/admin/energy-alerts",              label: "Energy Alerts",           icon: Zap,            roles: ["admin", "manager", "it_manager", "fms"] },
      { href: "/admin/customer-value",             label: "Customer Value",          icon: TrendingUp,     roles: ["admin"] },
      { href: "/admin/cost-parameters",             label: "Value Cost Settings",    icon: Calculator,     roles: ["admin"] },
      { href: "/audit-logs",                       label: "Audit Logs",              icon: ClipboardList, roles: ["admin", "manager"] },
      { href: "/admin/process-exceptions",         label: "Staff Exceptions",        icon: Flag,          roles: ["admin", "manager"] },
      { href: "/admin/approval-expiry",            label: "Approval Expiry",         icon: Hourglass,     roles: ["admin"] },
      // "Tally Sync" nav entry intentionally hidden — the automated bridge-sync
      // feature is shelved (superseded by Tally Inbox / tally_handoff_v2_enabled).
      // Page itself is NOT deleted — see docs/tally-integration-status.md before
      // re-adding this entry. Do not re-enable without explicit request.
      // { href: "/admin/tally-sync",    label: "Tally Sync",     icon: RefreshCw,     roles: ["admin"] },
      { href: "/infrastructure",      label: "Infrastructure", icon: Server,        roles: ["admin"] },
      { href: "/support",             label: "Support",        icon: LifeBuoy,      roles: ["admin"] },
      { href: "/admin/assistant-analytics", label: "Assistant Analytics", icon: MessageCircle, roles: ["admin"] },
      { href: "/settings",            label: "Settings",       icon: Settings,      roles: ["admin"] },
      { href: "/team",                label: "Team",           icon: UserPlus,      roles: ["admin", "manager", "sales_rep"] },
    ],
  },
];

function filterItems(items: NavItem[], userRole: string | null) {
  return items.filter(
    (item) => item.roles === null || (userRole && item.roles.includes(userRole))
  );
}

function currentHref(pathname: string, userRole: string | null): string | null {
  const all = [...topNavItems, ...navSections.flatMap((section) => section.items)];
  return activeHref(pathname, filterItems(all, userRole).map((item) => item.href));
}

function findActiveSection(pathname: string, userRole: string | null): string | null {
  for (const section of navSections) {
    const visible = filterItems(section.items, userRole);
    if (visible.some((item) => item.href === currentHref(pathname, userRole))) {
      return section.key;
    }
  }
  return null;
}

function CollapsibleSection({
  section,
  isOpen,
  onToggle,
  pathname,
  userRole,
  onNavigate,
  badges,
}: {
  section: NavSection;
  isOpen: boolean;
  onToggle: () => void;
  pathname: string;
  userRole: string | null;
  onNavigate: () => void;
  badges: BadgeCounts;
}) {
  const visibleItems = filterItems(section.items, userRole);
  if (visibleItems.length === 0) return null;

  // A collapsed section would otherwise hide the very badge meant to pull
  // attention to it, so its header carries the sum until it is opened.
  const sectionTotal = visibleItems.reduce(
    (sum, item) => sum + (item.badge ? (badges[item.badge] ?? 0) : 0),
    0,
  );

  const current = currentHref(pathname, userRole);
  const isActive = visibleItems.some((item) => item.href === current);

  return (
    <div>
      <button
        onClick={onToggle}
        className={cn(
          "flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
        )}
      >
        <section.icon className="h-5 w-5 shrink-0" />
        {section.label}
        {!isOpen && sectionTotal > 0 && (
          <CountPill count={sectionTotal} label={`${sectionTotal} items waiting on you in ${section.label}`} />
        )}
        <ChevronDown
          className={cn(
            "ml-auto h-4 w-4 shrink-0 transition-transform duration-200",
            isOpen ? "rotate-0" : "-rotate-90"
          )}
        />
      </button>
      {isOpen && (
        <div className="ml-4 mt-1 space-y-1 border-l border-sidebar-accent pl-3">
          {visibleItems.map((item) => {
            const itemActive = item.href === currentHref(pathname, userRole);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                className={cn(
                  "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                  itemActive
                    ? "bg-sidebar-accent text-sidebar-accent-foreground"
                    : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
                )}
              >
                <item.icon className="h-4 w-4 shrink-0" />
                {item.label}
                {item.badge && (
                  <CountPill count={badges[item.badge] ?? 0} label={BADGE_LABELS[item.badge](badges[item.badge] ?? 0)} />
                )}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const { sidebarOpen, setSidebarOpen } = useUiStore();
  const { user } = useCurrentUser();
  const userRole = user?.role ?? null;
  const badges = useSidebarBadges(!!userRole);
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  // Auto-expand the section containing the active route
  useEffect(() => {
    const active = findActiveSection(pathname, userRole);
    if (active) {
      setOpenSections((prev) => {
        if (prev.has(active)) return prev;
        const next = new Set(prev);
        next.add(active);
        return next;
      });
    }
  }, [pathname, userRole]);

  const toggleSection = useCallback((key: string) => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const closeSidebar = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);

  const visibleTopItems = filterItems(topNavItems, userRole);

  // Flat list of all searchable items (top items + section items + Help)
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    const results: { item: NavItem; section?: string }[] = [];
    for (const item of filterItems(topNavItems, userRole)) {
      if (item.label.toLowerCase().includes(q)) results.push({ item });
    }
    for (const section of navSections) {
      for (const item of filterItems(section.items, userRole)) {
        if (
          item.label.toLowerCase().includes(q) ||
          section.label.toLowerCase().includes(q)
        ) {
          results.push({ item, section: section.label });
        }
      }
    }
    const helpItem: NavItem = { href: "/help", label: "Help", icon: HelpCircle, roles: null };
    if ("help".includes(q)) results.push({ item: helpItem });
    return results;
  }, [search, userRole]);

  const clearSearch = useCallback(() => {
    setSearch("");
    searchRef.current?.blur();
  }, []);

  return (
    <>
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={closeSidebar}
        />
      )}

      {/* Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-sidebar text-sidebar-foreground transition-transform duration-200 lg:static lg:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        {/* Logo */}
        <div className="flex h-16 items-center justify-between px-6">
          <Link href="/dashboard" className="flex items-center gap-2">
            <img src="/logo-white.png" alt="The WorkVilla" className="h-8" />
          </Link>
          <button
            onClick={closeSidebar}
            className="rounded-md p-1 hover:bg-sidebar-accent lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Search */}
        <div className="px-3 pb-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-sidebar-foreground/40" />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") clearSearch();
              }}
              placeholder="Search menu..."
              className="w-full rounded-md border border-sidebar-accent bg-sidebar-accent/30 py-1.5 pl-8 pr-8 text-sm text-sidebar-foreground placeholder:text-sidebar-foreground/40 focus:outline-none focus:ring-1 focus:ring-sidebar-accent"
            />
            {search && (
              <button
                onClick={clearSearch}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-sidebar-foreground/40 hover:text-sidebar-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable nav area */}
        <nav className="flex-1 overflow-y-auto space-y-1 px-3 py-2">
          {searchResults ? (
            /* Search results — flat list */
            searchResults.length === 0 ? (
              <p className="px-3 py-4 text-sm text-sidebar-foreground/50 text-center">
                No matching menu items
              </p>
            ) : (
              searchResults.map(({ item, section }) => {
                const isActive = item.href === currentHref(pathname, userRole);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => { clearSearch(); closeSidebar(); }}
                    className={cn(
                      "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                      isActive
                        ? "bg-sidebar-accent text-sidebar-accent-foreground"
                        : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
                    )}
                  >
                    <item.icon className="h-5 w-5 shrink-0" />
                    <span className="flex-1">{item.label}</span>
                    {section && (
                      <span className="text-xs text-sidebar-foreground/40">{section}</span>
                    )}
                  </Link>
                );
              })
            )
          ) : (
            /* Normal navigation */
            <>
              {/* Top-level items */}
              {visibleTopItems.map((item) => {
                const isActive = item.href === currentHref(pathname, userRole);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={closeSidebar}
                    className={cn(
                      "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                      isActive
                        ? "bg-sidebar-accent text-sidebar-accent-foreground"
                        : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
                    )}
                  >
                    <item.icon className="h-5 w-5 shrink-0" />
                    {item.label}
                    {item.badge && (
                      <CountPill count={badges[item.badge] ?? 0} label={BADGE_LABELS[item.badge](badges[item.badge] ?? 0)} />
                    )}
                  </Link>
                );
              })}

              {/* Collapsible sections */}
              {navSections.map((section) => (
                <CollapsibleSection
                  key={section.key}
                  section={section}
                  isOpen={openSections.has(section.key)}
                  onToggle={() => toggleSection(section.key)}
                  pathname={pathname}
                  userRole={userRole}
                  onNavigate={closeSidebar}
                  badges={badges}
                />
              ))}
            </>
          )}
        </nav>

        {/* Help — pinned at bottom, always visible */}
        <div className="shrink-0 border-t border-sidebar-accent px-3 py-3">
          {/* Build badge — the commit SHA, with the build date in the tooltip. This was
              a semver from package.json until the workflow that bumped it turned out
              not to be able to merge its own PR, leaving the badge five weeks stale
              while reading as exact. The SHA is baked at build time, can't drift, and
              is what you'd actually search for to check whether a fix is live. */}
          {(() => {
            const sha =
              process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ||
              process.env.NEXT_PUBLIC_GIT_SHA;
            const date = process.env.NEXT_PUBLIC_BUILD_DATE;
            if (!sha) return null;
            return (
              <p
                className="px-3 pb-2 font-mono text-[10px] text-sidebar-foreground/35 select-none"
                title={date ? `built ${date}` : undefined}
              >
                {sha}
              </p>
            );
          })()}
          <Link
            href="/help"
            onClick={closeSidebar}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
              pathname === "/help" || pathname.startsWith("/help/")
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
            )}
          >
            <HelpCircle className="h-5 w-5 shrink-0" />
            Help
          </Link>
        </div>
      </aside>
    </>
  );
}

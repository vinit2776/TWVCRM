import { INBOX_ROLES } from "@/lib/tally-handoff";
import { phoneSearchDigits } from "@/lib/phone-search";

/** Sections of the ⌘K search, in the order they are shown. */
export const SEARCH_SECTIONS = [
  "leads", "deposits", "proposals", "contracts", "bookings", "billing", "proforma",
] as const;
export type SearchSection = (typeof SEARCH_SECTIONS)[number];

export const SEARCH_SECTION_LABELS: Record<SearchSection, string> = {
  leads: "Leads",
  deposits: "Security deposits",
  proposals: "Proposals",
  contracts: "Contracts",
  bookings: "Bookings",
  billing: "Billing invoices",
  proforma: "Proforma invoices",
};

export interface SearchHit {
  id: string;
  label: string;
  description: string;
  href: string;
}

export type SearchGroups = Partial<Record<SearchSection, SearchHit[]>>;

// Mirrors who sees each page in the sidebar. These tables are readable by any
// signed-in user under RLS, so this list is what keeps a section off a role
// that has no menu entry for it.
const SALES = ["admin", "manager", "sales_rep", "floor_manager", "viewer"];
const OPERATIONS = [...SALES, "accounts", "fms", "office_admin", "coordinator"];
const SECTION_ROLES: Record<Exclude<SearchSection, "leads">, readonly string[]> = {
  deposits: [...SALES, "coordinator", ...INBOX_ROLES],
  proposals: [...SALES, "accounts", "coordinator"],
  contracts: [...OPERATIONS, "it_manager", "it_technician"],
  bookings: OPERATIONS,
  billing: [...SALES, "accounts"],
  proforma: SALES,
};

/** Leads stay searchable by every signed-in user, as they were before sections existed. */
export function searchSectionsFor(role: string | null | undefined): SearchSection[] {
  if (!role) return [];
  return SEARCH_SECTIONS.filter((s) => s === "leads" || SECTION_ROLES[s].includes(role));
}

/** Commas, parens and quotes are PostgREST `or()` syntax; % _ \ * are wildcards. */
export function cleanSearchTerm(raw: string): string {
  return raw.slice(0, 80).replace(/[,()"'\\%_*]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Words that must each match some column, so "Rajesh Prasath" finds a first
 * and last name held apart. A phone number is kept whole.
 */
export function searchWords(term: string): string[] {
  if (phoneSearchDigits(term)) return [term];
  return term.split(" ").filter(Boolean).slice(0, 4);
}

interface ContractRef {
  contract_number?: string | null;
  status?: string | null;
}

const CONTRACT_RANK: Record<string, number> = {
  active: 0, accepted: 1, expired: 3, terminated: 4, cancelled: 5,
};

/**
 * A proposal can have several contracts, and the embed returns them as a list.
 * Pick the one staff would mean.
 */
export function pickContractNumber(embed: ContractRef | ContractRef[] | null | undefined): string | null {
  const list = (Array.isArray(embed) ? embed : embed ? [embed] : []).filter((c) => c.contract_number);
  list.sort((a, b) => (CONTRACT_RANK[a.status ?? ""] ?? 2) - (CONTRACT_RANK[b.status ?? ""] ?? 2));
  return list[0]?.contract_number ?? null;
}

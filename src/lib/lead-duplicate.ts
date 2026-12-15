// One phone number belongs to one lead. Before a lead is created, or its number changed, we look
// for any other lead (archived ones included) that already holds that number in its mobile or
// phone field, so staff add to the existing lead instead of making a second one.

import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeStoredPhone } from "@/lib/phone";
import { phoneMatchClauses } from "@/lib/phone-search";

/** Fewest digits a number needs before we look it up: shorter input matches too much. */
const MIN_DIGITS = 8;

export interface LeadPhoneMatch {
  id: string;
  first_name: string;
  last_name: string | null;
  company: string | null;
  mobile: string | null;
  phone: string | null;
  status: string;
  archived_at: string | null;
  created_at: string;
  owner_name: string | null;
  location_name: string | null;
}

/**
 * PostgREST `or()` clauses that find a lead holding any of `numbers`. Matches the stored
 * canonical form exactly, and also the same digits with any separators, because older leads
 * were saved as typed ("98765 43210", "+91-98765-43210"). Null when no number is long enough.
 */
export function leadPhoneMatchFilter(numbers: Array<string | null | undefined>): string | null {
  const clauses = new Set<string>();
  for (const raw of numbers) {
    const canonical = normalizeStoredPhone(raw);
    if (canonical.replace(/\D/g, "").length < MIN_DIGITS) continue;
    clauses.add(`mobile.eq.${canonical}`);
    clauses.add(`phone.eq.${canonical}`);
    for (const c of phoneMatchClauses(canonical, ["mobile", "phone"])) clauses.add(c);
  }
  return clauses.size ? [...clauses].join(",") : null;
}

/** The first other lead holding any of `numbers`, or null. `excludeLeadId` skips the lead being edited. */
export async function findLeadByPhone(
  supabase: SupabaseClient,
  numbers: Array<string | null | undefined>,
  excludeLeadId?: string,
): Promise<LeadPhoneMatch | null> {
  const filter = leadPhoneMatchFilter(numbers);
  if (!filter) return null;

  let query = supabase
    .from("leads")
    .select(
      "id, first_name, last_name, company, mobile, phone, status, archived_at, created_at, assigned_user:users!leads_assigned_to_fkey(full_name), location:locations!leads_location_id_fkey(name)",
    )
    .or(filter)
    .order("created_at", { ascending: true })
    .limit(1);
  if (excludeLeadId) query = query.neq("id", excludeLeadId);

  const { data, error } = await query;
  // A failed check must not let a duplicate through silently: the caller turns this into an error.
  if (error) throw new Error(`Lead phone check failed: ${error.message}`);
  const row = data?.[0] as unknown as
    | (Omit<LeadPhoneMatch, "owner_name" | "location_name"> & {
        assigned_user: Embedded<{ full_name: string | null }>;
        location: Embedded<{ name: string | null }>;
      })
    | undefined;
  if (!row) return null;

  const { assigned_user, location, ...rest } = row;
  return {
    ...rest,
    owner_name: one(assigned_user)?.full_name ?? null,
    location_name: one(location)?.name ?? null,
  };
}

// PostgREST returns a many-to-one embed as an object, but the generated types say array.
type Embedded<T> = T | T[] | null;
function one<T>(v: Embedded<T>): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

/** The message shown when a number is already taken. */
export function duplicatePhoneMessage(match: Pick<LeadPhoneMatch, "first_name" | "last_name">): string {
  const name = `${match.first_name} ${match.last_name ?? ""}`.trim();
  return `This number already belongs to the lead ${name}. Add to that lead instead of creating a new one.`;
}

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  activeProfile,
  priceCase,
  type BillingProfile,
  type BillingProfileLine,
  type BillTo,
} from "@/lib/vo-billing-profile";

export interface CaseProfileInput {
  purpose: string;
  locationId: string | null;
  termMonths: number;
  termExtraDays: number;
  /** Fee typed on the form; only a variable-rate profile uses it. */
  typedRate?: number | null;
  billTo?: BillTo | null;
}

export type ProfileLookup = { profile: BillingProfile; lines: BillingProfileLine[] };

export type CaseProfilePricing =
  | { kind: "none" }
  | { kind: "error"; message: string }
  | {
      kind: "priced";
      mode: "fixed" | "variable" | "ratio";
      profileVersion: number;
      /** Columns stamped onto the new case. */
      fields: {
        rate: number;
        billing_profile_id: string;
        payment_timing: "prepaid" | "postpaid";
        billing_mode: "proforma_first" | "gst_direct";
        bill_to: BillTo;
        customer_price: number | null;
        price_basis: Record<string, unknown>;
      };
    };

/**
 * Price a new aggregator case under the profile in force today. No profile
 * means the old rate-card path stays in charge. With a profile, the server
 * decides the fee: a client-sent fee is ignored unless the profile is
 * variable-rate, and a missing price line is an error, never a guess.
 */
export function priceCaseUnderProfile(
  profiles: readonly ProfileLookup[],
  today: string,
  input: CaseProfileInput
): CaseProfilePricing {
  const current = activeProfile(
    profiles.map((p) => ({ ...p, effective_from: p.profile.effective_from, version: p.profile.version })),
    today
  );
  if (!current) return { kind: "none" };
  const { profile, lines } = current;

  const billTo: BillTo | null = profile.bill_to === "per_case" ? input.billTo ?? null : profile.bill_to;
  if (!billTo) return { kind: "error", message: "Choose who this case is billed to" };

  const priced = priceCase(profile, lines, {
    purpose: input.purpose,
    locationId: input.locationId,
    termMonths: input.termMonths,
    termExtraDays: input.termExtraDays,
    typedPrice: input.typedRate,
    billTo,
  });
  if (!priced.ok) return { kind: "error", message: priced.reason };

  return {
    kind: "priced",
    mode: priced.mode,
    profileVersion: profile.version,
    fields: {
      rate: priced.fee,
      billing_profile_id: profile.id,
      payment_timing: profile.payment_timing,
      billing_mode: profile.invoice_type,
      bill_to: billTo,
      customer_price: priced.customerPrice,
      price_basis: priced.basis,
    },
  };
}

/**
 * Every profile version of an aggregator with its lines. A database without the
 * billing-profile tables yet (migration not applied) reads as "no profile".
 */
export async function loadAggregatorProfiles(
  supabase: SupabaseClient,
  aggregatorId: string
): Promise<ProfileLookup[]> {
  const { data, error } = await supabase
    .from("aggregator_billing_profiles")
    .select("*, lines:aggregator_billing_profile_lines(*)")
    .eq("aggregator_id", aggregatorId);
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message)) {
      return [];
    }
    throw new Error(error.message);
  }
  return (data ?? []).map((row) => {
    const { lines, ...profile } = row as BillingProfile & { lines: BillingProfileLine[] };
    return { profile: profile as BillingProfile, lines: (lines ?? []).map((l) => ({ ...l, fee: Number(l.fee), keep_percentage: l.keep_percentage == null ? null : Number(l.keep_percentage) })) };
  });
}

export const todayIso = () => new Date().toISOString().slice(0, 10);

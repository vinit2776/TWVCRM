/**
 * Aggregator billing profile: pure pricing and billing resolution.
 *
 * A profile is versioned and insert-only. A line is a price for one purpose,
 * location and term; the price is one upfront fee and is never multiplied by
 * the term. Money is rounded to paise.
 */

export type PricingMode = "fixed" | "variable" | "ratio";
export type BillTo = "aggregator" | "client";
export type PaymentTiming = "prepaid" | "postpaid";
export type InvoiceType = "proforma_first" | "gst_direct";

export interface BillingProfile {
  id: string;
  aggregator_id: string;
  version: number;
  pricing_mode: PricingMode;
  bill_to: BillTo | "per_case";
  payment_timing: PaymentTiming;
  invoice_type: InvoiceType;
  payment_due_days: number;
  invoice_email: string | null;
  effective_from: string; // YYYY-MM-DD
}

export interface BillingProfileLine {
  purpose: string;
  location_id: string | null;
  term_months: number;
  term_extra_days: number;
  fee: number;
  keep_percentage: number | null;
}

export interface PriceRequest {
  purpose: string;
  locationId: string | null;
  termMonths: number;
  termExtraDays: number;
  /** Variable-rate profiles only: the price typed on the case. */
  typedPrice?: number | null;
  /** Needed when the profile is per_case and the line is a ratio line. */
  billTo?: BillTo | null;
}

export type PriceResult =
  | {
      ok: true;
      mode: PricingMode;
      /** What the invoice bills (the aggregator's share when it is billed on a ratio). */
      fee: number;
      /** Ratio only: the price the end customer pays. */
      customerPrice: number | null;
      keepPercentage: number | null;
      /** Frozen onto the case so a later profile change never moves it. */
      basis: Record<string, unknown>;
    }
  | { ok: false; reason: string };

const toPaise = (rupees: number) => Math.round(rupees * 100);
const fromPaise = (paise: number) => paise / 100;

/** The profile in force on a date: latest effective date, then highest version. */
export function activeProfile<T extends Pick<BillingProfile, "effective_from" | "version">>(
  profiles: readonly T[],
  onDate: string
): T | null {
  const inForce = profiles.filter((p) => p.effective_from <= onDate);
  if (inForce.length === 0) return null;
  return inForce.reduce((best, p) =>
    p.effective_from > best.effective_from ||
    (p.effective_from === best.effective_from && p.version > best.version)
      ? p
      : best
  );
}

/** Exact location first, then the "any location" line. */
export function findLine(
  lines: readonly BillingProfileLine[],
  req: Pick<PriceRequest, "purpose" | "locationId" | "termMonths" | "termExtraDays">
): BillingProfileLine | null {
  const sameTerm = lines.filter(
    (l) =>
      l.purpose === req.purpose &&
      l.term_months === req.termMonths &&
      l.term_extra_days === req.termExtraDays
  );
  return (
    sameTerm.find((l) => req.locationId && l.location_id === req.locationId) ??
    sameTerm.find((l) => l.location_id === null) ??
    null
  );
}

export function priceCase(
  profile: Pick<BillingProfile, "id" | "version" | "pricing_mode" | "bill_to">,
  lines: readonly BillingProfileLine[],
  req: PriceRequest
): PriceResult {
  const base = { profile_id: profile.id, version: profile.version, mode: profile.pricing_mode };

  if (profile.pricing_mode === "variable") {
    const typed = req.typedPrice;
    if (typed == null || !Number.isFinite(typed) || typed <= 0) {
      return { ok: false, reason: "Enter the price for this case" };
    }
    const fee = fromPaise(toPaise(typed));
    return { ok: true, mode: "variable", fee, customerPrice: null, keepPercentage: null, basis: { ...base, fee } };
  }

  const line = findLine(lines, req);
  if (!line) {
    return { ok: false, reason: "The aggregator's billing profile has no price for this purpose, location and term" };
  }

  if (profile.pricing_mode === "fixed") {
    const fee = fromPaise(toPaise(line.fee));
    return { ok: true, mode: "fixed", fee, customerPrice: null, keepPercentage: null, basis: { ...base, fee } };
  }

  // Ratio: the line fee is the customer's price.
  const keep = line.keep_percentage;
  if (keep == null) return { ok: false, reason: "The ratio line has no share percentage" };
  const billTo = profile.bill_to === "per_case" ? req.billTo ?? null : profile.bill_to;
  if (!billTo) return { ok: false, reason: "Choose who this case is billed to" };
  const customerPrice = fromPaise(toPaise(line.fee));
  const fee = billTo === "aggregator" ? fromPaise(Math.round((toPaise(line.fee) * keep) / 100)) : customerPrice;
  return {
    ok: true,
    mode: "ratio",
    fee,
    customerPrice,
    keepPercentage: keep,
    basis: { ...base, customerPrice, keepPercentage: keep, billTo, fee },
  };
}

export interface CaseBillingInput {
  billing_profile_id: string | null;
  payment_timing: PaymentTiming | null;
  billing_mode: InvoiceType | null;
  bill_to: BillTo | null;
  aggregator_id: string | null;
}

export interface AggregatorBillingInput {
  billing_method: PaymentTiming | null;
  billing_mode: InvoiceType | null;
}

export interface ResolvedBilling {
  timing: PaymentTiming | null;
  invoiceType: InvoiceType | null;
  billTo: BillTo | null;
  source: "case_snapshot" | "aggregator_legacy" | "direct";
}

/**
 * How a case is billed. A case created under a profile carries its own snapshot
 * and wins; older cases fall back to the aggregator's legacy settings; direct
 * clients are billed up front to the client. A null field is unresolved and the
 * caller must refuse rather than guess.
 */
export function resolveCaseBilling(
  c: CaseBillingInput,
  aggregator: AggregatorBillingInput | null
): ResolvedBilling {
  if (!c.aggregator_id) {
    return { timing: "prepaid", invoiceType: c.billing_mode, billTo: "client", source: "direct" };
  }
  if (c.billing_profile_id) {
    return { timing: c.payment_timing, invoiceType: c.billing_mode, billTo: c.bill_to, source: "case_snapshot" };
  }
  const timing = aggregator?.billing_method ?? null;
  return {
    timing,
    invoiceType: aggregator?.billing_mode ?? null,
    // Postpaid aggregators are billed themselves; prepaid cases choose per case.
    billTo: timing === "postpaid" ? "aggregator" : c.bill_to,
    source: "aggregator_legacy",
  };
}

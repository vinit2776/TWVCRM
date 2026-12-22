import { z } from "zod";
import { VO_PURPOSES } from "@/lib/constants";
import { VO_TERM_MAX_EXTRA_DAYS } from "@/lib/vo-term";

const lineSchema = z.object({
  purpose: z.enum(VO_PURPOSES),
  location_id: z.string().uuid().nullable(),
  term_months: z.number().int().min(1).max(120),
  term_extra_days: z.number().int().min(0).max(VO_TERM_MAX_EXTRA_DAYS).default(0),
  fee: z.number().min(0).max(100_000_000),
  keep_percentage: z.number().min(1).max(99).nullable().default(null),
});

/**
 * A new billing profile version. Every choice is required: nothing is
 * preselected, and the reason and effective date are recorded with the version.
 */
export const billingProfileSchema = z
  .object({
    pricing_mode: z.enum(["fixed", "variable", "ratio"]),
    bill_to: z.enum(["aggregator", "client", "per_case"]),
    payment_timing: z.enum(["prepaid", "postpaid"]),
    invoice_type: z.enum(["proforma_first", "gst_direct"]),
    payment_due_days: z.number().int().min(0).max(365),
    invoice_email: z
      .string()
      .trim()
      .email()
      .nullable()
      .or(z.literal("").transform(() => null))
      .default(null),
    effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date it starts"),
    reason: z.string().trim().min(1, "Say why the profile is changing"),
    lines: z.array(lineSchema).default([]),
  })
  .superRefine((p, ctx) => {
    const fail = (message: string, path: (string | number)[] = []) =>
      ctx.addIssue({ code: "custom", message, path });

    if (p.pricing_mode === "variable") {
      if (p.lines.length > 0) fail("A variable-rate profile takes no price lines", ["lines"]);
      return;
    }
    if (p.lines.length === 0) fail("Add at least one price line", ["lines"]);

    const seen = new Set<string>();
    p.lines.forEach((l, i) => {
      if (p.pricing_mode === "ratio" && l.keep_percentage == null) {
        fail("Enter the share the aggregator keeps (1 to 99)", ["lines", i, "keep_percentage"]);
      }
      if (p.pricing_mode === "fixed" && l.keep_percentage != null) {
        fail("A fixed-rate line has no share", ["lines", i, "keep_percentage"]);
      }
      const key = [l.purpose, l.location_id ?? "any", l.term_months, l.term_extra_days].join("|");
      if (seen.has(key)) fail("Two lines have the same purpose, location and term", ["lines", i]);
      seen.add(key);
    });
  });

export type BillingProfileInput = z.infer<typeof billingProfileSchema>;

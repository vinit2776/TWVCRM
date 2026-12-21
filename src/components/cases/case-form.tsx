"use client";

import { useState, useEffect } from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { PRINT_FORMATS, PRINT_FORMAT_LABELS, type PrintFormat } from "@/lib/agreement-dates";
import { DEFAULT_RENEWAL_ESCALATION_PERCENT } from "@/lib/constants";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { VO_TERMS, VO_TERM_OTHER_KEY, termEndDate, termKeyFor } from "@/lib/vo-term";
import { createCaseSchema, type CreateCaseInput, type CasePersonInput } from "@/lib/validations";
import { CaseDetailWarnings, CasePeopleFields } from "@/components/cases/case-people-fields";
import { caseDetailWarnings } from "@/lib/case-details-rules";
import { toast } from "sonner";
import {
  VO_PURPOSES,
  VO_PURPOSE_LABELS,
  ENTITY_TYPES,
  ENTITY_TYPE_LABELS,
  CASE_DESIGNATION_OPTIONS,
  CASE_INVOICE_TYPES,
  CASE_INVOICE_TYPE_LABELS,
  CASE_INVOICE_TYPE_DESCRIPTIONS,
  CASE_PEOPLE_RULES,
} from "@/lib/constants";
import type { Aggregator, VoCase } from "@/types";
import { Loader2 } from "lucide-react";
import { LocationSelector } from "@/components/shared/location-selector";
import { preventEnterSubmit } from "@/lib/utils";

interface CaseFormProps {
  caseData?: VoCase;
  /** `people` is undefined when the list could not be read, so it is left alone. */
  onSubmit: (data: CreateCaseInput, people?: CasePersonInput[]) => Promise<void>;
  onCancel: () => void;
}

export function CaseForm({ caseData, onSubmit, onCancel }: CaseFormProps) {
  const [submitting, setSubmitting] = useState(false);
  // Null until known to be editable: saving must never wipe a list it couldn't read.
  const [people, setPeople] = useState<CasePersonInput[] | null>(caseData ? null : []);
  const existingId = caseData?.id;
  useEffect(() => {
    if (!existingId) return;
    let live = true;
    fetch(`/api/cases/${existingId}/people`)
      .then(async (res) => {
        const json = res.ok ? await res.json() : null;
        if (live && json?.available) {
          setPeople(json.data.map((p: CasePersonInput) => ({ ...p, pan: p.pan ?? "", aadhaar_last4: p.aadhaar_last4 ?? "" })));
        }
      })
      .catch(() => {});
    return () => { live = false; };
  }, [existingId]);
  const [aggregators, setAggregators] = useState<{ id: string; name: string; company_name?: string; code: string }[]>([]);
  const [customDesignation, setCustomDesignation] = useState(
    () => !!caseData?.represented_by_designation &&
      !(CASE_DESIGNATION_OPTIONS as readonly string[]).includes(caseData.represented_by_designation)
  );

  // The agreement screen links here when the address is what's missing.
  useEffect(() => {
    if (window.location.hash !== "#client-address") return;
    const card = document.getElementById("client-address");
    card?.scrollIntoView({ block: "center" });
    card?.querySelector("textarea")?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    fetch("/api/aggregators?limit=100&status=active")
      .then((res) => res.json())
      .then((json) => setAggregators(json.data || []))
      .catch(() => {});
  }, []);

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<CreateCaseInput>({
    resolver: zodResolver(createCaseSchema),
    defaultValues: {
      case_source: caseData?.case_source || "aggregator",
      aggregator_id: caseData?.aggregator_id || "",
      purpose: caseData?.purpose || "gst_registration",
      client_name: caseData?.client_name || "",
      // Never preselected: it decides which KYC list applies, so the user picks it.
      client_entity_type: caseData?.client_entity_type,
      client_company_name: caseData?.client_company_name || "",
      client_gst_number: caseData?.client_gst_number || "",
      client_pan_number: caseData?.client_pan_number || "",
      client_cin_number: caseData?.client_cin_number || "",
      client_email: caseData?.client_email || "",
      client_phone: caseData?.client_phone || "",
      client_address: caseData?.client_address || "",
      represented_by_name: caseData?.represented_by_name || "",
      represented_by_designation: caseData?.represented_by_designation || "",
      represented_by_id_type: caseData?.represented_by_id_type || "pan",
      // The API returns a stored Aadhaar masked; leave the box empty and show
      // the mask as a placeholder so a save can't write it back.
      represented_by_id_number:
        caseData?.represented_by_id_type === "aadhaar" ? "" : caseData?.represented_by_id_number || "",
      rate: caseData?.rate || undefined,
      // Unselected on a new case: the term decides what is billed, so the user chooses it.
      tenure_months: caseData?.tenure_months || undefined,
      tenure_extra_days: caseData?.tenure_extra_days ?? 0,
      agreement_fee_display: caseData?.agreement_fee_display ?? "amount",
      agreement_print_format: caseData?.agreement_print_format ?? undefined,
      renewal_escalation_percentage: caseData ? caseData.renewal_escalation_percentage ?? 0 : DEFAULT_RENEWAL_ESCALATION_PERCENT,
      start_date: caseData?.start_date || "",
      security_deposit: caseData?.security_deposit || 0,
      location_id: caseData?.location_id || "",
      // Loaded so editing never swaps in a schema default. For a new case the
      // invoice type is deliberately undefined: the user must pick it.
      billing_mode: caseData?.billing_mode,
      is_renewal: caseData?.is_renewal ?? false,
      notes: caseData?.notes || "",
      tags: caseData?.tags || [],
    },
  });

  // Held apart from the number so that clearing the box while typing doesn't hide it.
  const [escalationOn, setEscalationOn] = useState(caseData ? (caseData.renewal_escalation_percentage ?? 0) > 0 : true);
  const caseSource = watch("case_source");
  const billingMode = watch("billing_mode");
  const entityType = watch("client_entity_type");
  // Once an agreement is signed (or out for signature) the name and entity type are fixed by it: the API refuses a change, so
  // the fields are locked here and the note points to the addendum.
  const identityLocked = !!existingId && [caseData?.agreement?.status, caseData?.ll_agreement?.status].some((st) => st === "executed" || st === "signing");
  const representedByDesignation = watch("represented_by_designation");
  const representedByIdType = watch("represented_by_id_type");
  const purpose = watch("purpose");
  const startDate = watch("start_date");
  const tenureMonths = watch("tenure_months");
  const tenureExtraDays = watch("tenure_extra_days");
  const [termKey, setTermKey] = useState(termKeyFor(caseData?.tenure_months, caseData?.tenure_extra_days));
  const showCompanyFields = entityType && !["individual", "proprietorship"].includes(entityType);

  // Calculate end date from start date + tenure
  const endDate = termEndDate(startDate, tenureMonths, tenureExtraDays) ?? "";

  // Aggregator billing profile: when one is in force the server prices the case,
  // so the form shows the price it will get instead of taking a typed fee.
  const aggregatorId = watch("aggregator_id");
  const locationId = watch("location_id");
  const billTo = watch("bill_to");
  const typedRate = watch("rate");
  const [quote, setQuote] = useState<{
    has_profile: boolean;
    pricing_mode?: "fixed" | "variable" | "ratio";
    bill_to_per_case?: boolean;
    ready?: boolean;
    fee?: number;
    customer_price?: number | null;
    message?: string;
  } | null>(null);
  useEffect(() => {
    if (caseData || caseSource !== "aggregator" || !aggregatorId) {
      setQuote(null);
      return;
    }
    const q = new URLSearchParams({ purpose, term_extra_days: String(tenureExtraDays ?? 0) });
    if (tenureMonths) q.set("term_months", String(tenureMonths));
    if (locationId) q.set("location_id", locationId);
    if (billTo) q.set("bill_to", billTo);
    if (typedRate) q.set("rate", String(typedRate));
    let live = true;
    fetch(`/api/aggregators/${aggregatorId}/billing-profile/price?${q}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => live && setQuote(j?.data ?? null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [caseData, caseSource, aggregatorId, purpose, tenureMonths, tenureExtraDays, locationId, billTo, typedRate]);
  const profilePriced = quote?.has_profile && quote.pricing_mode !== "variable";

  // Only some fields print their error inline, so a failure on any other
  // field would make Save do nothing with no message anywhere.
  const onInvalid = (formErrors: FieldErrors<CreateCaseInput>) => {
    const [field, error] = Object.entries(formErrors)[0] ?? [];
    const message = (error as { message?: string } | undefined)?.message;
    toast.error(
      field
        ? `Could not save — ${field.replace(/_/g, " ")}: ${message ?? "invalid value"}`
        : "Could not save — please check the form for errors.",
    );
  };

  // Warnings only: a case with gaps still saves.
  const detailWarnings = caseDetailWarnings(watch(), people);

  const onFormSubmit = async (data: CreateCaseInput) => {
    setSubmitting(true);
    try {
      if (!caseData && !data.agreement_print_format) {
        toast.error("Choose how the agreement is printed: A4, stamp paper or e-stamp.");
        return;
      }
      const payload = { ...data };
      // Neither is edited on this form: invoice type is changed on the Billing
      // tab, and the renewal flag is set only by renewal itself.
      if (caseData) {
        delete payload.billing_mode;
        delete payload.is_renewal;
      }
      // Editing: an empty ID box means "keep the stored number". Drop the pair
      // so neither the number nor a changed type reaches the server alone.
      if (caseData && !payload.represented_by_id_number) {
        delete payload.represented_by_id_number;
        delete payload.represented_by_id_type;
      }
      await onSubmit(payload, people ?? undefined);
    } catch {
      // error handled by parent
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit(onFormSubmit, onInvalid)} onKeyDown={preventEnterSubmit} className="space-y-6">
      {/* Aggregator + Purpose */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Case Details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Referral Source *</Label>
              <Select
                value={caseSource}
                onValueChange={(val) => {
                  setValue("case_source", val as CreateCaseInput["case_source"]);
                  if (val === "direct") {
                    setValue("aggregator_id", "");
                    setValue("aggregator_contact_id", "");
                  }
                }}
                disabled={!!caseData}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select source" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="aggregator">Aggregator</SelectItem>
                  <SelectItem value="direct">Direct Client</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {caseSource === "aggregator" && (
              <div className="space-y-2">
                <Label>Aggregator *</Label>
                <Select
                  value={watch("aggregator_id")}
                  onValueChange={(val) => setValue("aggregator_id", val)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select aggregator" />
                  </SelectTrigger>
                  <SelectContent>
                    {aggregators.map((agg) => (
                      <SelectItem key={agg.id} value={agg.id}>
                        {agg.company_name || agg.name} ({agg.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.aggregator_id && (
                  <p className="text-sm text-red-500">{errors.aggregator_id.message}</p>
                )}
              </div>
            )}
            {caseSource === "direct" && !caseData && (
              <div className="space-y-2">
                <Label htmlFor="billing_mode">Invoice Type *</Label>
                <Select
                  value={billingMode ?? ""}
                  onValueChange={(val) =>
                    setValue("billing_mode", val as CreateCaseInput["billing_mode"], { shouldValidate: true })
                  }
                >
                  <SelectTrigger id="billing_mode" aria-invalid={!!errors.billing_mode}>
                    <SelectValue placeholder="Select invoice type" />
                  </SelectTrigger>
                  <SelectContent>
                    {CASE_INVOICE_TYPES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {CASE_INVOICE_TYPE_LABELS[mode]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.billing_mode ? (
                  <p className="text-sm text-red-500">{errors.billing_mode.message}</p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {billingMode
                      ? CASE_INVOICE_TYPE_DESCRIPTIONS[billingMode]
                      : "Required. Decides whether this client is sent a proforma first or a GST invoice directly."}
                  </p>
                )}
              </div>
            )}
            <div className="space-y-2">
              <Label>Purpose *</Label>
              <Select
                value={watch("purpose")}
                onValueChange={(val) => setValue("purpose", val as CreateCaseInput["purpose"])}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select purpose" />
                </SelectTrigger>
                <SelectContent>
                  {VO_PURPOSES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {VO_PURPOSE_LABELS[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Location</Label>
              <LocationSelector
                value={watch("location_id") || null}
                onValueChange={(id) => setValue("location_id", id || "")}
                includeAllOption
                placeholder="Select location"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="client_entity_type">Entity Type *</Label>
              <Select
                value={entityType ?? ""}
                disabled={identityLocked}
                onValueChange={(val) =>
                  setValue("client_entity_type", val as CreateCaseInput["client_entity_type"], { shouldValidate: true })
                }
              >
                <SelectTrigger id="client_entity_type" aria-invalid={!!errors.client_entity_type}>
                  <SelectValue placeholder="Select entity type" />
                </SelectTrigger>
                <SelectContent>
                  {ENTITY_TYPES.map((e) => (
                    <SelectItem key={e} value={e}>
                      {ENTITY_TYPE_LABELS[e]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.client_entity_type ? (
                <p className="text-sm text-red-500">{errors.client_entity_type.message}</p>
              ) : (
                !entityType && (
                  <p className="text-xs text-muted-foreground">Required. Decides which KYC documents apply.</p>
                )
              )}
              {identityLocked && (
                <p className="text-xs text-muted-foreground">Fixed by the signed agreement. To change it, use Change name or entity on the case page.</p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Client Info */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Client Information</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Client Name *</Label>
              <Input {...register("client_name")} placeholder="Full name" readOnly={identityLocked} />
              {errors.client_name && <p className="text-sm text-red-500">{errors.client_name.message}</p>}
              {identityLocked && <p className="text-xs text-muted-foreground">Fixed by the signed agreement. Use Change name or entity on the case page.</p>}
            </div>
            {showCompanyFields && (
              <div className="space-y-2">
                <Label>Company Name</Label>
                <Input {...register("client_company_name")} readOnly={identityLocked} />
              </div>
            )}
            <div className="space-y-2">
              <Label>Email</Label>
              <Input type="email" {...register("client_email")} />
            </div>
            <div className="space-y-2">
              <Label>Phone</Label>
              <Input {...register("client_phone")} />
            </div>
            <div className="space-y-2">
              <Label>Company / Entity PAN Number</Label>
              <Input {...register("client_pan_number")} placeholder="XXXXX1234X" />
            </div>
            <div className="space-y-2">
              <Label>GST Number</Label>
              <Input {...register("client_gst_number")} />
            </div>
            {showCompanyFields && (
              <div className="space-y-2">
                <Label>CIN Number</Label>
                <Input {...register("client_cin_number")} />
              </div>
            )}
            <div className="space-y-2">
              <Label>Represented By</Label>
              <Input {...register("represented_by_name")} placeholder="Name of authorized signatory" />
            </div>
            <div className="space-y-2">
              <Label>Designation</Label>
              <Select
                value={customDesignation ? "other" : representedByDesignation || ""}
                onValueChange={(val) => {
                  if (val === "other") {
                    setCustomDesignation(true);
                    setValue("represented_by_designation", "");
                  } else {
                    setCustomDesignation(false);
                    setValue("represented_by_designation", val);
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select designation" />
                </SelectTrigger>
                <SelectContent>
                  {CASE_DESIGNATION_OPTIONS.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d}
                    </SelectItem>
                  ))}
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
              {customDesignation && (
                <Input
                  className="mt-2"
                  placeholder="Enter designation"
                  {...register("represented_by_designation")}
                />
              )}
            </div>
            <div className="space-y-2">
              <Label>Representative ID Type</Label>
              <Select
                value={representedByIdType || "pan"}
                onValueChange={(val) => {
                  setValue("represented_by_id_type", val as CreateCaseInput["represented_by_id_type"]);
                  setValue("represented_by_id_number", "");
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pan">PAN</SelectItem>
                  <SelectItem value="aadhaar">Aadhaar</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>
                {representedByIdType === "aadhaar" ? "Representative Aadhaar" : "Representative PAN"}
              </Label>
              <Input
                {...register("represented_by_id_number")}
                onChange={(e) => {
                  const val = e.target.value;
                  setValue(
                    "represented_by_id_number",
                    representedByIdType === "aadhaar" ? val.replace(/\D/g, "") : val.toUpperCase()
                  );
                }}
                placeholder={
                  representedByIdType === "aadhaar"
                    ? caseData?.represented_by_id_type === "aadhaar" && caseData.represented_by_id_number
                      ? `${caseData.represented_by_id_number} — type a new number to replace`
                      : "12-digit Aadhaar number"
                    : "e.g. ABCDE1234F"
                }
                maxLength={representedByIdType === "aadhaar" ? 12 : 10}
                inputMode={representedByIdType === "aadhaar" ? "numeric" : "text"}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Client Address */}
      <Card id="client-address">
        <CardHeader>
          <CardTitle className="text-base">Client Address</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            <Label>Address</Label>
            <Textarea
              {...register("client_address")}
              rows={3}
              placeholder="Full address, including city, state and pincode"
            />
            <p className="text-xs text-muted-foreground">
              Used as-is in the proposal and agreement.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Commercial */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Commercial Details</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Licence fee, before tax (INR) {caseSource === "direct" && "*"}</Label>
              {profilePriced ? (
                <>
                  <Input
                    value={quote?.fee != null ? String(quote.fee) : ""}
                    disabled
                    className="bg-muted"
                    placeholder="Choose the purpose and term"
                  />
                  <p className="text-xs text-muted-foreground">
                    {quote?.message ??
                      (quote?.customer_price != null
                        ? `Set by the aggregator's billing profile. The customer pays ${quote.customer_price}.`
                        : "Set by the aggregator's billing profile.")}
                  </p>
                </>
              ) : (
              <Input
                type="number"
                {...register("rate", { valueAsNumber: true })}
                placeholder={caseSource === "direct" ? "Required — no rate card for direct clients" : "Auto-fills from rate card if blank"}
              />
              )}
              {profilePriced ? null : caseSource === "aggregator" ? (
                <p className="text-xs text-muted-foreground">
                  {quote?.has_profile ? "Variable rate: enter the price for this case." : "Leave blank to use aggregator rate card"}
                </p>
              ) : (
                errors.rate && <p className="text-sm text-red-500">{errors.rate.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label>Term *</Label>
              <Select
                value={termKey}
                onValueChange={(key) => {
                  setTermKey(key);
                  const t = VO_TERMS.find((x) => x.key === key);
                  if (t) {
                    setValue("tenure_months", t.months, { shouldValidate: true });
                    setValue("tenure_extra_days", t.extraDays);
                  } else {
                    // "Other": the user types the months; no extra days.
                    setValue("tenure_months", undefined as unknown as number);
                    setValue("tenure_extra_days", 0);
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose the term" />
                </SelectTrigger>
                <SelectContent>
                  {VO_TERMS.map((t) => (
                    <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>
                  ))}
                  <SelectItem value={VO_TERM_OTHER_KEY}>Other (months)</SelectItem>
                </SelectContent>
              </Select>
              {termKey === VO_TERM_OTHER_KEY && (
                <Input type="number" min={1} placeholder="Months" {...register("tenure_months", { valueAsNumber: true })} />
              )}
              {errors.tenure_months && <p className="text-sm text-red-500">{errors.tenure_months.message}</p>}
              <p className="text-xs text-muted-foreground">One upfront fee for the whole term; it is not multiplied.</p>
            </div>
            {quote?.has_profile && quote.bill_to_per_case && (
              <div className="space-y-2">
                <Label>Billed to *</Label>
                <Select value={billTo ?? ""} onValueChange={(v) => setValue("bill_to", v as "aggregator" | "client")}>
                  <SelectTrigger><SelectValue placeholder="Choose who is billed" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="aggregator">The aggregator</SelectItem>
                    <SelectItem value="client">The end client</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-2">
              <Label>Start Date</Label>
              <Input type="date" {...register("start_date")} />
            </div>
            <div className="space-y-2">
              <Label>End Date</Label>
              <Input type="date" value={endDate} disabled className="bg-muted" />
              <p className="text-xs text-muted-foreground">Auto-calculated from start date + tenure</p>
            </div>
            <div className="space-y-2">
              <Label>Agreement printed on {!caseData && "*"}</Label>
              <Select
                value={watch("agreement_print_format") ?? ""}
                onValueChange={(v) => setValue("agreement_print_format", v as PrintFormat, { shouldDirty: true })}
              >
                <SelectTrigger aria-label="Agreement printed on">
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {PRINT_FORMATS.map((f) => (
                    <SelectItem key={f} value={f}>{PRINT_FORMAT_LABELS[f]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">As the customer prefers. Stamp dates are entered on the Agreement tab.</p>
            </div>
            <div className="space-y-2">
              <Label>Licence fee on the agreement</Label>
              <Select
                value={watch("agreement_fee_display") ?? "amount"}
                onValueChange={(v) => setValue("agreement_fee_display", v as "amount" | "invoice", { shouldDirty: true })}
              >
                <SelectTrigger aria-label="Licence fee on the agreement">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="amount">Show the amount</SelectItem>
                  <SelectItem value="invoice">Show the invoice number and date</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {watch("agreement_fee_display") === "invoice"
                  ? "Drafts show XXXXX until the invoice number exists."
                  : "The invoice number, once there is one, appears only in the heading."}
              </p>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="escalation-on">Escalation on renewal</Label>
                <Switch
                  id="escalation-on"
                  checked={escalationOn}
                  onCheckedChange={(on: boolean) => {
                    setEscalationOn(on);
                    setValue("renewal_escalation_percentage", on ? DEFAULT_RENEWAL_ESCALATION_PERCENT : 0, { shouldDirty: true });
                  }}
                />
              </div>
              {escalationOn && (
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  aria-label="Renewal escalation percentage"
                  {...register("renewal_escalation_percentage", { valueAsNumber: true })}
                />
              )}
              <p className="text-xs text-muted-foreground">
                {escalationOn
                  ? "Percentage added to the current fee at each renewal, and written into the agreement."
                  : "Renews at the same fee. The agreement says nothing about an increase."}
              </p>
              {errors.renewal_escalation_percentage && (
                <p className="text-sm text-red-500">{errors.renewal_escalation_percentage.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label>Security Deposit (INR)</Label>
              <Input type="number" {...register("security_deposit", { valueAsNumber: true })} />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Notes */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Notes</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Textarea {...register("notes")} rows={3} placeholder="Additional notes..." />
          <p className="text-xs text-muted-foreground">
            Internal only — never shown to the client or printed on the proposal/agreement.
          </p>
        </CardContent>
      </Card>

      {people && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{CASE_PEOPLE_RULES[entityType ?? ""]?.title ?? "People"}</CardTitle>
          </CardHeader>
          <CardContent>
            <CasePeopleFields entityType={entityType} people={people} onChange={setPeople} />
          </CardContent>
        </Card>
      )}

      <CaseDetailWarnings warnings={detailWarnings} />

      {/* Actions */}
      <div className="flex justify-end gap-3">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={submitting}>
          {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {caseData ? "Update Case" : "Create Case"}
        </Button>
      </div>
    </form>
  );
}

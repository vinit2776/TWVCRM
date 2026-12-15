"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, AlertTriangle, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { LEAD_STATUS_LABELS, LEAD_STATUS_COLORS } from "@/lib/constants";
import { formatDate } from "@/lib/utils";
import type { LeadPhoneMatch } from "@/lib/lead-duplicate";

interface NewLeadMobileStepProps {
  initialMobile?: string;
  /** A match already known, e.g. from the server refusing a save. */
  initialMatch?: LeadPhoneMatch | null;
  onClear: (mobile: string) => void;
  onCancel: () => void;
}

/** Step 1 of a new lead: the mobile number, checked before any other detail is asked. */
export function NewLeadMobileStep({ initialMobile = "", initialMatch = null, onClear, onCancel }: NewLeadMobileStepProps) {
  const [mobile, setMobile] = useState(initialMobile);
  const [checking, setChecking] = useState(false);
  const [match, setMatch] = useState<LeadPhoneMatch | null>(initialMatch);
  const [error, setError] = useState<string | null>(null);

  const digits = mobile.replace(/\D/g, "");

  const check = async () => {
    if (digits.length < 10) {
      setError("Enter a 10-digit mobile number");
      return;
    }
    setError(null);
    setChecking(true);
    try {
      const res = await fetch(`/api/leads/phone-check?number=${encodeURIComponent(mobile.trim())}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Could not check the number");
      if (body.match) setMatch(body.match as LeadPhoneMatch);
      else onClear(mobile.trim());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-lg border p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Step 1 of 2 · Mobile number</h2>
          <p className="text-sm text-muted-foreground">
            We check the number first, so the same person is never entered twice.
          </p>
        </div>
        <div className="space-y-2 max-w-sm">
          <Label htmlFor="new-lead-mobile">
            Mobile <span className="text-destructive">*</span>
          </Label>
          <Input
            id="new-lead-mobile"
            inputMode="tel"
            autoFocus
            value={mobile}
            placeholder="98765 43210"
            onChange={(e) => {
              setMobile(e.target.value);
              setMatch(null);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void check();
              }
            }}
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        {!match && (
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void check()} disabled={checking}>
              {checking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowRight className="mr-2 h-4 w-4" />}
              Check and continue
            </Button>
          </div>
        )}
      </div>

      {match && <ExistingLeadCard match={match} onTryAnother={() => setMatch(null)} />}
    </div>
  );
}

/** The lead that already holds a number, with the ways forward. Creating a second one is not offered. */
export function ExistingLeadCard({
  match,
  onTryAnother,
  tryAnotherLabel = "Use a different number",
}: {
  match: LeadPhoneMatch;
  onTryAnother: () => void;
  tryAnotherLabel?: string;
}) {
  const name = `${match.first_name} ${match.last_name ?? ""}`.trim();
  const rows: Array<[string, string | null]> = [
    ["Company", match.company],
    ["Mobile", match.mobile],
    ["Phone", match.phone],
    ["Owner", match.owner_name],
    ["Location", match.location_name],
    ["Created", formatDate(match.created_at)],
  ];

  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-4 dark:border-amber-800 dark:bg-amber-950/30">
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold">This number is already a lead</p>
          <p className="text-sm text-muted-foreground">
            A new lead can&apos;t be created with it. Add this enquiry to the existing lead, or correct its details.
          </p>
        </div>
      </div>

      <div className="rounded-md border bg-background p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-base font-semibold">{name}</span>
          <Badge variant="secondary" className={LEAD_STATUS_COLORS[match.status]}>
            {LEAD_STATUS_LABELS[match.status] ?? match.status}
          </Badge>
          {match.archived_at && <Badge variant="outline">Archived</Badge>}
        </div>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
          {rows
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <dt className="text-muted-foreground w-20 shrink-0">{k}</dt>
                <dd className="font-medium break-all">{v}</dd>
              </div>
            ))}
        </dl>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link href={`/leads/${match.id}/activity`}>Add to this lead</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href={`/leads/${match.id}/edit`}>Edit this lead</Link>
        </Button>
        <Button type="button" variant="ghost" onClick={onTryAnother}>
          {tryAnotherLabel}
        </Button>
      </div>
    </div>
  );
}

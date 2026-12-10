"use client";

import { memo } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useBookingForm } from "./booking-form-context";

/** Customer details when a booking aggregator pays: who pays, then who is coming. */
export const AggregatorFields = memo(function AggregatorFields() {
  const {
    aggregators, aggregator, selectAggregator,
    guestName, setGuestName, guestPhone, setGuestPhone,
    aggregatorBookingId, setAggregatorBookingId,
  } = useBookingForm();

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="booking-aggregator">Booking aggregator *</Label>
        <select
          id="booking-aggregator"
          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
          value={aggregator?.id ?? ""}
          onChange={(e) => selectAggregator(e.target.value)}
        >
          <option value="">Choose…</option>
          {aggregators.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {aggregators.length === 0 && (
          <p className="text-xs text-muted-foreground">None set up yet. An admin adds them under Operations → Booking Aggregators.</p>
        )}
      </div>

      {aggregator && (
        <div className="rounded-md border border-orange-300 bg-orange-50 p-3 text-sm font-semibold text-orange-800">
          Room billed to {aggregator.name}. Do not collect it from the attendee.
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="attendee-name">Attendee name * (person coming)</Label>
          <Input id="attendee-name" value={guestName} onChange={(e) => setGuestName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="attendee-mobile">Attendee mobile *</Label>
          <Input id="attendee-mobile" type="tel" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="aggregator-ref">Aggregator&apos;s booking ID *</Label>
          <Input id="aggregator-ref" value={aggregatorBookingId} onChange={(e) => setAggregatorBookingId(e.target.value)} />
        </div>
      </div>
    </div>
  );
});

"use client";

/**
 * Past bookings that are still open, shown at the top of the Bookings page
 * until each is closed out. Paid ones come first: they can't be invoiced yet.
 */

import { useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Clock } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/utils";
import { paymentLabel, type PendingBooking, type OpenBooking } from "@/lib/booking-pending";

export type PendingCloseRow = PendingBooking<OpenBooking & {
  guest_name: string | null;
  lead: { first_name: string | null; last_name: string | null } | null;
  space: { name: string | null } | null;
}>;

const FILTERS = [
  { key: "all", label: "All", match: () => true },
  { key: "paid", label: "Paid, waiting for invoice", match: (b: PendingCloseRow) => b.payment_status === "paid" },
  { key: "unpaid", label: "Payment pending", match: (b: PendingCloseRow) => ["pending", "partial"].includes(b.payment_status) },
  { key: "other", label: "Other", match: (b: PendingCloseRow) => !["paid", "pending", "partial"].includes(b.payment_status) },
] as const;

const COLLAPSED_ROWS = 8;

export function PendingCloseCard({ rows }: { rows: PendingCloseRow[] }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const [expanded, setExpanded] = useState(false);
  if (rows.length === 0) return null;

  const filtered = rows.filter(FILTERS.find((f) => f.key === filter)!.match);
  const shown = expanded ? filtered : filtered.slice(0, COLLAPSED_ROWS);

  return (
    <Card className="border-amber-300">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2 text-amber-800">
          <Clock className="h-4 w-4" />Pending close-out
          <Badge variant="secondary" className="text-xs bg-amber-100 text-amber-800">{rows.length}</Badge>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Past bookings that are still open. None of them can be invoiced until closed.
        </p>
        <div className="flex flex-wrap gap-1.5 pt-1">
          {FILTERS.map((f) => {
            const count = rows.filter(f.match).length;
            if (count === 0) return null;
            return (
              <Button
                key={f.key}
                size="sm"
                variant={filter === f.key ? "default" : "outline"}
                className="h-7 rounded-full text-xs"
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
              >
                {f.label} {count}
              </Button>
            );
          })}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {shown.map((b) => {
          const name = b.lead ? `${b.lead.first_name ?? ""} ${b.lead.last_name ?? ""}`.trim() : b.guest_name;
          return (
            <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs">
              <Link href={`/bookings/${b.id}`} className="min-w-0 flex-1 hover:underline">
                <span className="font-mono">{b.booking_number}</span> · {name || "Guest"} · {formatDate(b.booking_date)}
                <span className="block text-muted-foreground">
                  {b.space?.name ?? "Room"} · {b.status === "checked_in" ? "Checked in, not checked out" : "Never checked in"}
                </span>
              </Link>
              <span className="font-medium text-red-700">{b.days_late} {b.days_late === 1 ? "day" : "days"} late</span>
              <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200">Pending</Badge>
              <span className="w-32 text-right">
                {formatCurrency(b.amount)}
                <span className={`block ${b.payment_status === "paid" ? "text-green-700" : "text-muted-foreground"}`}>
                  {paymentLabel(b.payment_status)}
                </span>
              </span>
              <Button asChild size="sm" variant={b.can_close_out ? "default" : "outline"} className="w-24">
                <Link href={b.can_close_out ? `/bookings/${b.id}?closeout=1` : `/bookings/${b.id}`}>
                  {b.can_close_out ? "Close out" : "Open"}
                </Link>
              </Button>
            </div>
          );
        })}
        {filtered.length > COLLAPSED_ROWS && (
          <div className="border-t p-2 text-center">
            <Button variant="ghost" size="sm" onClick={() => setExpanded(!expanded)}>
              {expanded ? "Show fewer" : `Show all ${filtered.length}`}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

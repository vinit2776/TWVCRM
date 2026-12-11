"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Handshake, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BookingAggregatorDialog } from "@/components/bookings/booking-aggregator-dialog";
import { BOOKING_AGGREGATOR_MANAGE_ROLES, type BookingAggregator } from "@/lib/aggregator-booking";
import { currentFyStartYear, soaFyOptions } from "@/lib/statement-of-account";
import { formatDate } from "@/lib/utils";

export default function BookingAggregatorsPage() {
  const [list, setList] = useState<BookingAggregator[] | null>(null);
  const [role, setRole] = useState("");
  const [editing, setEditing] = useState<BookingAggregator | "new" | null>(null);
  const [fy, setFy] = useState(currentFyStartYear());
  const [busy, setBusy] = useState<string | null>(null);
  const [unsent, setUnsent] = useState<{ id: string; booking_number: string; booking_date: string; guest_name: string | null; booking_aggregator: { name: string } | null }[]>([]);

  const load = useCallback(async () => {
    const res = await fetch("/api/booking-aggregators");
    const json = await res.json().catch(() => ({}));
    if (!res.ok) toast.error(json.error || "Couldn't load booking aggregators");
    setList(json.data ?? []);
  }, []);

  useEffect(() => {
    load();
    fetch("/api/booking-aggregators/unsent").then((r) => r.json()).then((j) => setUnsent(j.data ?? [])).catch(() => {});
    fetch("/api/me").then((r) => r.json()).then((j) => setRole(j.role ?? "")).catch(() => {});
  }, [load]);

  const canManage = (BOOKING_AGGREGATOR_MANAGE_ROLES as readonly string[]).includes(role);
  const canSend = ["admin", "manager", "accounts", "sales_rep"].includes(role);

  const act = async (id: string, path: string, done: (data: { sent_to?: string; count?: number }) => string) => {
    setBusy(`${id}:${path}`);
    const res = await fetch(`/api/booking-aggregators/${id}/${path}`, { method: "POST" });
    const json = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) toast.error(json.error || "That didn't work. Try again.");
    else toast.success(done(json.data));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Booking Aggregators</h1>
          <p className="text-sm text-muted-foreground">
            For room bookings paid after the event. Virtual office aggregators are a separate list.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canSend && (
            <select
              aria-label="Statement year"
              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={fy}
              onChange={(e) => setFy(Number(e.target.value))}
            >
              {soaFyOptions().map((o) => {
                const year = Number(o.from.slice(0, 4));
                return <option key={year} value={year}>{o.label}</option>;
              })}
            </select>
          )}
          {canManage && (
            <Button onClick={() => setEditing("new")}>
              <Plus className="mr-1 h-4 w-4" />Add booking aggregator
            </Button>
          )}
        </div>
      </div>

      {unsent.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-semibold">Proforma not sent: {unsent.length} checked-out booking{unsent.length > 1 ? "s" : ""}</p>
          <ul className="mt-2 space-y-1">
            {unsent.map((b) => (
              <li key={b.id}>
                <Link className="underline" href={`/bookings/${b.id}`}>{b.booking_number}</Link>
                {" · "}{formatDate(b.booking_date)} · {b.booking_aggregator?.name} · {b.guest_name}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          {list === null ? (
            <div className="flex justify-center p-10"><Loader2 className="h-5 w-5 animate-spin" /></div>
          ) : list.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">
              <Handshake className="mx-auto mb-2 h-6 w-6" />
              No booking aggregators yet.{!canManage && " Ask an admin, manager, sales rep or coordinator to add one."}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Proformas go to</TableHead>
                  <TableHead>Due after</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell>
                      <div className="font-medium">{a.name}</div>
                      <div className="text-xs text-muted-foreground">{a.company_name}</div>
                    </TableCell>
                    <TableCell>{a.billing_email}</TableCell>
                    <TableCell>{a.payment_due_days} days</TableCell>
                    <TableCell><Badge variant="outline">{a.is_active ? "Active" : "Inactive"}</Badge></TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        {canSend && (
                          <>
                            <Button variant="outline" size="sm" asChild>
                              <a href={`/api/booking-aggregators/${a.id}/statement-of-account?fy=${fy}`} target="_blank" rel="noreferrer">Statement</a>
                            </Button>
                            <Button variant="outline" size="sm" disabled={busy !== null}
                              onClick={() => act(a.id, `statement-of-account?fy=${fy}`, (d) => `Statement sent to ${d.sent_to}`)}>
                              Email statement
                            </Button>
                            <Button variant="outline" size="sm" disabled={busy !== null}
                              onClick={() => act(a.id, "reminder", (d) => `Reminder sent for ${d.count} booking(s)`)}>
                              Remind
                            </Button>
                          </>
                        )}
                        {canManage && <Button variant="outline" size="sm" onClick={() => setEditing(a)}>Edit</Button>}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {editing && (
        <BookingAggregatorDialog
          aggregator={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}
    </div>
  );
}

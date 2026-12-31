"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFetch } from "@/hooks/use-fetch";
import { formatCurrency, formatDate } from "@/lib/utils";
import { send } from "./shared";

interface Item {
  id: string; amount: number; collected_by: string | null; collected_at: string | null; created_at: string;
  handover_requested_at: string | null;
  collector: { full_name: string } | null;
  booking: { id: string; booking_number: string; guest_name: string | null; guest_company: string | null } | null;
}
interface BookingCash { items: Item[]; box_opened_at: string | null; viewer: { id: string; role: string } }

export const useBookingCash = (all: boolean) => useFetch<BookingCash | null>("/api/petty-cash/booking-cash", {
  params: all ? { scope: "all" } : {},
  initialData: null,
  select: (json) => json as unknown as BookingCash,
});

const act = async (body: object) => send<{ in_box?: boolean }>("/api/petty-cash/booking-cash", "POST", body);

/**
 * Cash taken for bookings, waiting to reach Accounts. It is kept apart from the spending balance:
 * it cannot be spent. `all` is the Accounts view, where they confirm the notes arrived.
 */
export function BookingCashCard({ all = false, onChanged }: { all?: boolean; onChanged?: () => void }) {
  const { data, error, refetch } = useBookingCash(all);
  const [unticked, setUnticked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  if (error) return <p className="text-sm text-red-600">Could not load booking cash: {error}</p>;
  if (!data || data.items.length === 0) return null;

  const total = data.items.reduce((t, i) => t + Number(i.amount), 0);
  const toHand = data.items.filter((i) => !i.handover_requested_at);
  const ticked = toHand.filter((i) => !unticked.includes(i.id));
  const beforeBox = (i: Item) => !data.box_opened_at || (i.collected_at ?? i.created_at) < data.box_opened_at;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      toast.success(await work());
      refetch();
      onChanged?.();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  };

  return (
    <Card><CardContent className="space-y-2 pt-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium">
            Booking cash {all ? "not yet with Accounts" : "to hand over"} <span className="font-normal text-muted-foreground">— cannot be spent</span>
          </p>
          <p className="text-3xl font-bold">{formatCurrency(total)}</p>
        </div>
        {!all && toHand.length > 0 && (
          <Button disabled={busy || ticked.length === 0}
            onClick={() => run(async () => { await act({ action: "hand", ids: ticked.map((i) => i.id) }); return "Accounts will confirm when they have counted it."; })}>
            Hand over {formatCurrency(ticked.reduce((t, i) => t + Number(i.amount), 0))} to Accounts
          </Button>
        )}
      </div>
      <ul className="divide-y text-sm">
        {data.items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <label className="flex items-center gap-2">
              {!all && !i.handover_requested_at && (
                <input type="checkbox" checked={!unticked.includes(i.id)}
                  onChange={(e) => setUnticked((u) => (e.target.checked ? u.filter((x) => x !== i.id) : [...u, i.id]))} />
              )}
              <span>
                {i.booking ? <Link href={`/bookings/${i.booking.id}`} className="font-mono underline">{i.booking.booking_number}</Link> : "Booking"}
                {" · "}{i.booking?.guest_company || i.booking?.guest_name || ""}{" · "}{formatDate(i.collected_at ?? i.created_at)}
                {all && <span className="text-muted-foreground"> · with {i.collector?.full_name ?? "unknown"}</span>}
                {all && beforeBox(i) && <span className="block text-xs text-muted-foreground">Taken before the cash box was started, so confirming does not add it to the box.</span>}
              </span>
            </label>
            <span className="flex items-center gap-2">
              <Badge variant="secondary" className={i.handover_requested_at ? "bg-blue-100 text-blue-800" : "bg-orange-100 text-orange-800"}>
                {i.handover_requested_at ? "Waiting for Accounts to confirm" : all ? "Not handed over" : "With you"}
              </Badge>
              <strong>{formatCurrency(Number(i.amount))}</strong>
              {all && (i.collected_by === data.viewer.id
                ? <span className="text-xs text-muted-foreground">Someone else must confirm yours</span>
                : <Button size="sm" variant={i.handover_requested_at ? "default" : "outline"} disabled={busy}
                    onClick={() => window.confirm(`You have counted and received ${formatCurrency(Number(i.amount))}?`) && run(async () => {
                      const { in_box } = await act({ action: "confirm", id: i.id });
                      return in_box ? "Received. Added to the cash box." : "Received. Not added to the box (taken before it started).";
                    })}>
                    I received it
                  </Button>)}
            </span>
          </li>
        ))}
      </ul>
    </CardContent></Card>
  );
}

/** Box cash taken to the bank. */
export function BankDeposit({ balance, onDone }: { balance: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const value = Number(amount);

  const save = async () => {
    setBusy(true);
    try {
      await act({ action: "deposit", amount: value, reference: reference.trim() });
      toast.success("Recorded. The cash box has gone down.");
      setOpen(false); setAmount(""); setReference("");
      onDone();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not record it"); }
    finally { setBusy(false); }
  };

  return (
    <>
      <Button variant="outline" disabled={balance <= 0} onClick={() => setOpen(true)}>Deposit to bank</Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deposit box cash in the bank</DialogTitle>
            <DialogDescription>The box holds {formatCurrency(balance)}. It goes down by what you enter.</DialogDescription>
          </DialogHeader>
          <Input type="number" min="1" placeholder="Amount (₹)" aria-label="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <Input placeholder="Bank slip or reference number" aria-label="Bank reference" value={reference} onChange={(e) => setReference(e.target.value)} />
          <Button disabled={busy || !(value > 0) || value > balance || reference.trim().length < 3} onClick={save}>Record deposit</Button>
        </DialogContent>
      </Dialog>
    </>
  );
}

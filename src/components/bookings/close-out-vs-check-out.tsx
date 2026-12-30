"use client";

/**
 * Shown when someone presses Check Out on a booking from an earlier day: the two
 * buttons record different things, and Close out is almost always the right one.
 */

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

const ROWS = [
  { what: "Use it when", closeOut: "The visit is over and was missed on the day", checkOut: "The customer is only leaving now" },
  { what: "Check-out time saved", closeOut: "Left blank", checkOut: "Today, right now" },
  { what: "Extra time", closeOut: "None added. Billed as booked", checkOut: "May suggest a charge, going by the clock time now" },
  { what: "Record", closeOut: "Marked closed late, with your reason", checkOut: "Looks like a normal check-out" },
];

export function CloseOutVsCheckOutDialog({
  open, onOpenChange, daysLate, onCloseOut, onCheckOut,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  daysLate: number;
  onCloseOut: () => void;
  onCheckOut: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Close out or Check Out?</DialogTitle>
          <DialogDescription>This booking was {daysLate} days ago.</DialogDescription>
        </DialogHeader>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b text-left">
              <th className="py-1.5 pr-2 font-medium" />
              <th className="py-1.5 pr-2 font-medium">Close out (recommended)</th>
              <th className="py-1.5 font-medium">Check Out</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.what} className="border-b align-top">
                <td className="py-1.5 pr-2 text-muted-foreground">{r.what}</td>
                <td className="py-1.5 pr-2">{r.closeOut}</td>
                <td className="py-1.5">{r.checkOut}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => { onOpenChange(false); onCheckOut(); }}>Check Out anyway</Button>
          <Button onClick={() => { onOpenChange(false); onCloseOut(); }}>Close out</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

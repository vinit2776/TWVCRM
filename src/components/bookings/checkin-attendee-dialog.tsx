"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

export interface CheckInAttendee {
  same_person: boolean;
  name?: string;
  phone?: string;
  email?: string;
  company?: string;
  people: number;
}

/** Check-in step for aggregator bookings: who actually turned up. */
export function CheckInAttendeeDialog({
  open,
  onOpenChange,
  bookedName,
  bookedPhone,
  defaultPeople,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookedName: string;
  bookedPhone: string;
  defaultPeople: number;
  busy: boolean;
  onConfirm: (attendee: CheckInAttendee) => void;
}) {
  const [same, setSame] = useState(true);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [people, setPeople] = useState(String(defaultPeople));
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const count = Number(people);
    if (!Number.isInteger(count) || count < 1) return setError("Enter how many people came");
    if (!same) {
      if (name.trim().length < 2) return setError("Enter the name of the person who came");
      if (!/^\d{10}$/.test(phone.trim())) return setError("Enter their 10-digit mobile number");
      if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError("That email address looks wrong");
    }
    setError(null);
    onConfirm(same
      ? { same_person: true, people: count }
      : { same_person: false, name: name.trim(), phone: phone.trim(), email: email.trim(), company: company.trim(), people: count });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Check in</DialogTitle>
          <DialogDescription>Who is here to use the room?</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3">
            <Checkbox checked={same} onCheckedChange={(v) => setSame(v === true)} className="mt-0.5" />
            <span className="text-sm">
              <span className="font-medium">The person here is the one booked</span>
              <span className="block text-muted-foreground">{bookedName}{bookedPhone ? ` · ${bookedPhone}` : ""}</span>
            </span>
          </label>

          {!same && (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="ci-name">Name of the person who came *</Label>
                <Input id="ci-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ci-phone">Mobile number *</Label>
                <Input id="ci-phone" inputMode="numeric" maxLength={10} value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))} placeholder="10 digits" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="ci-email">Email (optional)</Label>
                  <Input id="ci-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ci-company">Company (optional)</Label>
                  <Input id="ci-company" value={company} onChange={(e) => setCompany(e.target.value)} />
                </div>
              </div>
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="ci-people">How many people came</Label>
            <Input id="ci-people" type="number" min={1} max={100} className="w-24" value={people} onChange={(e) => setPeople(e.target.value)} />
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={busy}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Check in
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

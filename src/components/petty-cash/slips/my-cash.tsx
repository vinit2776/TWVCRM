"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { amountOwed, isOpen, slipFigures } from "@/lib/petty-cash-slips";
import { formatCurrency } from "@/lib/utils";
import { send, useSlips } from "./shared";
import { SlipCard } from "./slip-card";

/** Everything the signed-in person has taken, and what they still have to send. */
export function MyCash() {
  const { data, loading, error, refetch } = useSlips("mine");
  const [claiming, setClaiming] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [saving, setSaving] = useState(false);
  if (error) return <p className="text-sm text-red-600">Could not load your petty cash: {error}</p>;
  if (!data) return <div className="h-32 animate-pulse rounded-lg bg-muted" />;

  const figures = data.slips.map((s) => slipFigures(s, data.today));
  const toSend = figures.reduce((t, f) => t + f.toSend, 0);
  const withAccounts = data.slips.reduce((t, s, i) => t + (isOpen(s) ? figures[i].sent : 0), 0);
  const notSubmitted = data.slips.reduce((t, s, i) => t + (isOpen(s) ? figures[i].draft : 0), 0);
  const owedToMe = data.slips.reduce((t, s) => t + amountOwed(s), 0);
  const current = data.slips.filter((s) => isOpen(s) || s.status === "to_repay" || s.status === "ready" || s.status === "waiting_admin");

  const claim = async () => {
    setSaving(true);
    try {
      await send("/api/petty-cash/slips/claims", "POST", { purpose: purpose.trim() });
      toast.success("Claim opened. Now add the bills and submit it.");
      setClaiming(false);
      setPurpose("");
      refetch();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not open the claim"); }
    finally { setSaving(false); }
  };
  const past = data.slips.filter((s) => s.status === "cleared");

  return (
    <div className={`space-y-4 ${loading ? "opacity-60" : ""}`}>
      {notSubmitted > 0 && (
        <p role="alert" className="rounded-md border-2 border-orange-500 bg-orange-50 px-3 py-2 text-sm text-orange-900">
          <strong>{formatCurrency(notSubmitted)} is added but not submitted.</strong> Press Submit on the slip below, or Accounts will not check it.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card><CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">You still need to submit bills for</p>
          <p className="text-3xl font-bold">{formatCurrency(toSend)}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">Submitted, waiting for Accounts</p>
          <p className="text-3xl font-bold text-blue-700">{formatCurrency(withAccounts)}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">We owe you</p>
          <p className="text-3xl font-bold">{formatCurrency(owedToMe)}</p>
        </CardContent></Card>
      </div>
      <Card><CardContent className="pt-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Paid for something with your own money?</p>
          <p className="text-xs text-muted-foreground">Claim it here, even if no cash was given to you.</p>
        </div>
        <Button variant="outline" onClick={() => setClaiming(true)}>+ Claim what I paid</Button>
      </CardContent></Card>
      <Dialog open={claiming} onOpenChange={setClaiming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Claim money you paid yourself</DialogTitle>
            <DialogDescription>Next you add the bills. Accounts checks them and pays you back.</DialogDescription>
          </DialogHeader>
          <Input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="What was it for? e.g. Tube light, urgent" />
          <Button disabled={saving || purpose.trim().length < 3} onClick={claim}>Continue</Button>
        </DialogContent>
      </Dialog>
      {current.length === 0 && (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          You are not holding any company cash. When Accounts gives you some, it appears here.
        </CardContent></Card>
      )}
      {current.map((s) => <SlipCard key={s.id} slip={s} viewer={data.viewer} today={data.today} onChanged={refetch} mine />)}
      {past.length > 0 && (
        <details className="space-y-3">
          <summary className="cursor-pointer text-sm font-medium">Cleared slips ({past.length})</summary>
          {past.map((s) => <SlipCard key={s.id} slip={s} viewer={data.viewer} today={data.today} onChanged={refetch} mine />)}
        </details>
      )}
    </div>
  );
}

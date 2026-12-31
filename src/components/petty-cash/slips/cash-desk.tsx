"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { canGiveCash, amountOwed, canDecideSlip, isOpen, notAcknowledged, slipFigures, type PcSlip } from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";
import { GiveCashDialog } from "./give-cash-dialog";
import { BoxCard } from "./box";
import { BookingCashCard, useBookingCash } from "./booking-cash";
import { BoxSpendDialog } from "./box-spend";
import { AccountedHistory, BoxSpendHistory, PettySearch } from "./history";
import { CheckQueue, Heads } from "./checking";
import { send, useRefetchOn, useSlips, type SlipsResponse } from "./shared";
import { LedgerBook } from "./ledger";
import { deskLine, type LedgerPerson } from "@/lib/petty-cash-ledger";
import { useFetch } from "@/hooks/use-fetch";

/** Who has company money, how much, since when — and giving more. */
export function CashDesk() {
  const { data, loading, error, refetch } = useSlips("all");
  const [giving, setGiving] = useState(false);
  const [spending, setSpending] = useState(false);
  if (error) return <p className="text-sm text-red-600">Could not load the cash desk: {error}</p>;
  if (!data) return <div className="h-48 animate-pulse rounded-lg bg-muted" />;

  const open = data.slips.filter(isOpen).map((s) => ({ slip: s, f: slipFigures(s, data.today) }));
  const total = (pick: (x: (typeof open)[number]) => number) => open.reduce((t, x) => t + pick(x), 0);
  const overdue = open.filter((x) => x.f.overdue);
  const waiting = data.slips.filter((s) => s.status === "waiting_admin");
  const ready = data.slips.filter((s) => s.status === "ready");
  const toCheck = data.slips.reduce((n, s) => n + s.lines.filter((l) => l.status === "sent").length, 0);

  return (
    <div className={`space-y-4 ${loading ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {data.viewer.role === "accounts" && (
          // A plain link so the page reloads and shows the tab, which Accounts otherwise does not see.
          <a className="mr-auto text-sm underline text-muted-foreground" href="/petty-cash?tab=my-cash">Paid with your own money? Claim it</a>
        )}
        {canGiveCash(data.viewer.role) && (
          <>
            <Button variant="outline" onClick={() => setSpending(true)}>Spend from box</Button>
            <Button onClick={() => setGiving(true)}><Plus className="h-4 w-4 mr-1" />Give petty cash</Button>
          </>
        )}
      </div>
      <PettySearch scope="all" version={data} onChanged={refetch} />
      <BoxCard viewer={data.viewer} version={data} />
      <BookingCashCard all onChanged={refetch} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Waiting on staff" value={total((x) => x.f.toSend)} note="Not sent yet. Chase these." />
        <Stat label="Waiting on Accounts" value={total((x) => x.f.sent)} note="Sent. Check them, do not chase." tone="text-blue-700" />
        <Stat label="Overdue from staff" value={overdue.reduce((t, x) => t + x.f.toSend, 0)} note={`${overdue.length} slip${overdue.length === 1 ? "" : "s"} past the date`} tone="text-red-600" />
      </div>
      <Budget data={data} onChanged={refetch} />
      {waiting.length > 0 && <Waiting slips={waiting} data={data} onChanged={refetch} />}
      {ready.length > 0 && <Ready slips={ready} data={data} onChanged={refetch} />}
      <Tabs defaultValue="who">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="who">Cash books</TabsTrigger>
          <TabsTrigger value="spends">Spent from box</TabsTrigger>
          <TabsTrigger value="check">To check ({toCheck})</TabsTrigger>
          <TabsTrigger value="done">Accounted</TabsTrigger>
          <TabsTrigger value="heads">Accounting heads</TabsTrigger>
        </TabsList>
        <TabsContent value="who" className="mt-3"><Holders data={data} onChanged={refetch} /></TabsContent>
        <TabsContent value="spends" className="mt-3"><BoxSpendHistory version={data} onChanged={refetch} /></TabsContent>
        <TabsContent value="check" className="mt-3"><CheckQueue data={data} onChanged={refetch} /></TabsContent>
        <TabsContent value="done" className="mt-3"><AccountedHistory viewer={data.viewer} version={data} onChanged={refetch} /></TabsContent>
        <TabsContent value="heads" className="mt-3"><Heads /></TabsContent>
      </Tabs>
      <BoxSpendDialog open={spending} onOpenChange={setSpending} onDone={refetch}
        leftThisMonth={Math.max(0, (data.budget?.limit ?? 0) - (data.budget?.used ?? 0))} approvalAbove={data.approvalAbove ?? 5000} />
      <GiveCashDialog data={data} open={giving} onOpenChange={setGiving} onDone={refetch} />
    </div>
  );
}

function Stat({ label, value, note, tone }: { label: string; value: number; note: string; tone?: string }) {
  return (
    <Card><CardContent className="pt-6">
      <p className="text-sm font-medium">{label}</p>
      <p className={`text-2xl font-bold ${tone ?? ""}`}>{formatCurrency(value)}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
    </CardContent></Card>
  );
}

function Budget({ data, onChanged }: { data: SlipsResponse; onChanged: () => void }) {
  const limit = data.budget?.limit ?? 0;
  const used = data.budget?.used ?? 0;
  const [value, setValue] = useState<string | null>(null);
  const isAdmin = data.viewer.role === "admin";

  const save = async () => {
    try {
      await send("/api/petty-cash/slips/settings", "PATCH", { budget: Number(value) });
      toast.success("Monthly limit saved.");
      setValue(null);
      onChanged();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not save"); }
  };

  return (
    <Card className="border-dashed"><CardContent className="pt-6 space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-sm font-medium">This month&apos;s spending limit <span className="font-normal text-muted-foreground">— an allowance, not money in hand</span></p>
          <p className="text-xs text-muted-foreground">
            {formatCurrency(used)} of {formatCurrency(limit)} given or spent this month, cash and transfers together
            {used > limit && limit > 0 && <strong className="text-amber-700"> · {formatCurrency(used - limit)} over the limit, approved by admin</strong>}
          </p>
        </div>
        <p><span className="text-2xl font-bold">{formatCurrency(Math.max(0, limit - used))}</span> <span className="text-xs text-muted-foreground">left to give without admin</span></p>
      </div>
      <div className="h-2 rounded-full bg-muted overflow-hidden">
        <div className={`h-full ${limit && used / limit > 0.85 ? "bg-amber-500" : "bg-primary"}`} style={{ width: `${limit ? Math.min(100, (used / limit) * 100) : 0}%` }} />
      </div>
      {limit === 0 && (
        <p className="rounded-md bg-amber-50 text-amber-800 text-sm px-3 py-2">
          No monthly limit is set, so every handover needs admin approval. {isAdmin ? "Press \"Set the limit\" below." : "Ask an admin to set it here."}
        </p>
      )}
      {isAdmin && (value === null ? (
        <Button size="sm" variant="outline" onClick={() => setValue(String(limit || ""))}>{limit ? "Change the limit" : "Set the limit"}</Button>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Input type="number" min="0" className="max-w-[160px]" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Monthly limit" />
          <Button size="sm" onClick={save} disabled={value === ""}>Save limit</Button>
          <Button size="sm" variant="outline" onClick={() => setValue(null)}>Cancel</Button>
        </div>
      ))}
    </CardContent></Card>
  );
}

function Waiting({ slips, data, onChanged }: { slips: PcSlip[]; data: SlipsResponse; onChanged: () => void }) {
  const [rejecting, setRejecting] = useState<PcSlip | null>(null);
  const [note, setNote] = useState("");

  const act = async (slip: PcSlip, body: object, done: string) => {
    try {
      await send(`/api/petty-cash/slips/${slip.id}`, "PATCH", body);
      toast.success(done);
      setRejecting(null);
      setNote("");
      onChanged();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Past the monthly limit — waiting for admin ({slips.length})</CardTitle>
        <p className="text-xs text-muted-foreground">Nobody hands over this money until an admin approves it.</p>
      </CardHeader>
      <CardContent className="divide-y">
        {slips.map((s) => {
          const decision = canDecideSlip(data.viewer.role, data.viewer.id, s);
          return (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
              <div>
                <p className="font-medium">{s.person_name} — {s.purpose}</p>
                <p className="text-xs text-muted-foreground">{s.slip_number} · asked by {s.created_by_name} · {formatCurrency(s.over_budget_by ?? 0)} past the limit</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-semibold">{formatCurrency(s.amount)}</span>
                {decision.ok ? (
                  <>
                    <Button size="sm" onClick={() => act(s, { action: "approve" }, "Approved. Accounts can hand it over.")}>Approve</Button>
                    <Button size="sm" variant="outline" className="text-red-600" onClick={() => setRejecting(s)}>Reject</Button>
                  </>
                ) : (
                  <span className="max-w-[220px] text-right text-xs text-muted-foreground">{decision.reason}</span>
                )}
                {s.created_by === data.viewer.id && (
                  <Button size="sm" variant="ghost" onClick={() => act(s, { action: "cancel" }, "Cancelled.")}>Cancel request</Button>
                )}
              </div>
            </div>
          );
        })}
      </CardContent>
      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this request</DialogTitle>
            <DialogDescription>Accounts sees your reason. No money changes hands.</DialogDescription>
          </DialogHeader>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why not?" />
          <Button variant="destructive" disabled={note.trim().length < 3}
            onClick={() => rejecting && act(rejecting, { action: "reject", note: note.trim() }, "Rejected.")}>Reject</Button>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Ready({ slips, data, onChanged }: { slips: PcSlip[]; data: SlipsResponse; onChanged: () => void }) {
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [vouchers, setVouchers] = useState<Record<string, string>>({});
  const act = async (slip: PcSlip, body: object, done: string) => {
    try {
      await send(`/api/petty-cash/slips/${slip.id}`, "PATCH", body);
      toast.success(done);
      onChanged();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
  };

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Approved by admin — {canGiveCash(data.viewer.role) ? "hand over now" : "for Accounts to hand over"} ({slips.length})</CardTitle></CardHeader>
      <CardContent className="divide-y">
        {slips.map((s) => (
          <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
            <div>
              <p className="font-medium">{s.person_name} — {s.purpose}</p>
              <p className="text-xs text-muted-foreground">{s.slip_number}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{formatCurrency(s.amount)}</span>
              {s.method !== "cash" && (
                <Input className="h-8 w-44" placeholder="Transaction reference" value={refs[s.id] ?? ""} onChange={(e) => setRefs({ ...refs, [s.id]: e.target.value })} />
              )}
              {!canGiveCash(data.viewer.role) ? (
                <span className="text-xs text-muted-foreground">Accounts hands this over.</span>
              ) : s.person_id === data.viewer.id ? (
                <span className="text-xs text-muted-foreground">This is for you, so someone else must hand it over.</span>
              ) : (
                <>
                {s.kind === "box" && (
                  <Input className="h-8 w-44" placeholder="Tally voucher no" aria-label="Tally voucher number" value={vouchers[s.id] ?? ""} onChange={(e) => setVouchers({ ...vouchers, [s.id]: e.target.value })} />
                )}
                <Button size="sm" disabled={(s.method !== "cash" && !refs[s.id]?.trim()) || (s.kind === "box" && !vouchers[s.id]?.trim())}
                  onClick={() => act(s, { action: "hand", reference: refs[s.id]?.trim() || undefined, voucher_no: vouchers[s.id]?.trim() || undefined }, "Recorded as given.")}>
                  {s.kind === "box" ? "I have paid it" : s.method === "cash" ? "I have handed it over" : "I have transferred it"}
                </Button>
                </>
              )}
              <Button size="sm" variant="ghost" onClick={() => window.confirm("Cancel this slip? No money will be recorded.") && act(s, { action: "cancel" }, "Cancelled.")}>Cancel</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function Holders({ data, onChanged }: { data: SlipsResponse; onChanged: () => void }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [reminder, setReminder] = useState<{ name: string; phone: string | null; text: string; note: string } | null>(null);

  // Everyone who has ever had a book, so a settled person can still be opened.
  const books = useFetch<LedgerPerson[]>("/api/petty-cash/slips/ledger", {
    params: { scope: "people" },
    initialData: [],
    select: (json) => (json as unknown as { people: LedgerPerson[] }).people,
  });
  useRefetchOn(data, books.refetch);
  const booking = useBookingCash(true);
  useRefetchOn(data, booking.refetch);

  const groups = new Map<string, PcSlip[]>();
  for (const s of data.slips.filter((x) => isOpen(x) || x.status === "to_repay")) {
    const key = s.person_id ?? `name:${s.person_name}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  for (const b of books.data) if (!groups.has(b.key)) groups.set(b.key, []);
  // Someone holding only booking cash has no book yet, but still has notes to hand in.
  const bookingItems = booking.data?.items ?? [];
  for (const i of bookingItems) if (i.collected_by && !groups.has(i.collected_by)) groups.set(i.collected_by, []);
  const rows = [...groups.entries()].map(([key, slips]) => {
    const book = books.data.find((b) => b.key === key);
    const figures = slips.map((s) => slipFigures(s, data.today));
    const owing = slips.filter((_, i) => figures[i].toSend > 0);
    const first = slips[0];
    const held = bookingItems.filter((i) => i.collected_by === key);
    return {
      key, slips, owing, book,
      line: deskLine(book?.balance ?? 0, slips, held),
      name: first?.person_name ?? book?.name ?? held[0]?.collector?.full_name ?? "Unknown",
      phone: first?.person_phone ?? data.people?.find((p) => p.id === key)?.phone ?? null,
      toSend: figures.reduce((t, f) => t + f.toSend, 0),
      overdue: figures.some((f) => f.overdue),
      lateAmount: figures.reduce((t, f) => t + (f.overdue ? f.toSend : 0), 0),
      since: owing.map((s) => s.given_at!).sort()[0] ?? null,
      weOwe: slips.reduce((t, s) => t + amountOwed(s), 0),
      unconfirmed: slips.filter(notAcknowledged),
      noVoucher: slips.flatMap((s) => s.lines).filter((l) => l.status === "accepted" && l.kind !== "return" && !l.voucher_no).length,
    };
  }).sort((a, b) => Number(b.overdue) - Number(a.overdue) || Number(b.toSend > 0) - Number(a.toSend > 0) || (a.since ?? "").localeCompare(b.since ?? ""));

  const remind = async (row: (typeof rows)[number]) => {
    try {
      for (const s of row.owing) await send(`/api/petty-cash/slips/${s.id}`, "PATCH", { action: "remind" });
      setReminder({
        name: row.name, phone: row.phone,
        note: "Logged on the slip, and sent in the app if they have a login. You can also send it on WhatsApp.",
        text: `Hi ${row.name.split(" ")[0]}, please submit bills for ${formatCurrency(row.toSend)} of petty cash (${row.owing.map((s) => s.slip_number).join(", ")}). Open Petty Cash → My spends.`,
      });
      onChanged();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not send the reminder"); }
  };

  // Nothing is recorded or sent from here: the person already got an in-app alert when the money was given.
  const askToConfirm = (row: (typeof rows)[number]) => setReminder({
    name: row.name, phone: row.phone,
    note: "Send this on WhatsApp. The mark goes away once they confirm.",
    text: `Hi ${row.name.split(" ")[0]}, please confirm you received ${formatCurrency(row.unconfirmed.reduce((t, s) => t + s.amount, 0))} of petty cash (${row.unconfirmed.map((s) => s.slip_number).join(", ")}). Open Petty Cash → My spends and tap "Yes, I received".`,
  });

  const digits = reminder?.phone?.replace(/\D/g, "") ?? "";
  const wa = digits ? `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}?text=${encodeURIComponent(reminder!.text)}` : null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Cash books ({rows.length})</CardTitle>
        <p className="text-xs text-muted-foreground">People to chase come first. Press a name to open their book: money given is a debit, spends and returns are a credit.</p>
      </CardHeader>
      <CardContent className="divide-y">
        {rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No cash books yet.</p>}
        {rows.length > 0 && (
          <div className="hidden pb-2 text-xs text-muted-foreground sm:grid sm:grid-cols-[1.2fr_1fr_1.3fr] sm:gap-3">
            <span>Person</span><span>Cash on hand now</span><span className="text-right">Waiting for Accounts</span>
          </div>
        )}
        {rows.map((r) => (
          <div key={r.key} className="py-2">
            <div className="grid items-center gap-2 sm:grid-cols-[1.2fr_1fr_1.3fr] sm:gap-3">
              <button type="button" className="flex items-center gap-1 text-left font-medium" aria-expanded={openKey === r.key} onClick={() => setOpenKey(openKey === r.key ? null : r.key)}>
                {openKey === r.key ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}{r.name}
              </button>
              <div>
                <p className="text-xl font-bold">{formatCurrency(r.line.onHand)}</p>
                <p className="text-xs text-muted-foreground">
                  {[
                    r.line.petty > 0 && `petty cash ${formatCurrency(r.line.petty)}`,
                    r.line.bookingCash > 0 && `booking cash ${formatCurrency(r.line.bookingCash)}`,
                    r.line.owed > 0 && `we owe them ${formatCurrency(r.line.owed)}`,
                    r.since && `held since ${formatDate(r.since)}`,
                  ].filter(Boolean).join(" · ") || "nothing held"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 text-sm sm:justify-end">
                {r.line.toApprove > 0 && <Badge variant="secondary" className="text-xs bg-blue-100 text-blue-800">{r.line.toApprove} to approve · {formatCurrency(r.line.toApproveAmount)}</Badge>}
                {r.line.toReceive > 0 && <Badge variant="secondary" className="text-xs bg-orange-100 text-orange-800">{r.line.toReceive} booking cash to receive</Badge>}
                {r.line.withAdmin > 0 && <Badge variant="secondary" className="text-xs bg-purple-100 text-purple-800">{r.line.withAdmin} with admin first</Badge>}
                {r.unconfirmed.length > 0 && (
                  <Badge variant="secondary" className="text-xs bg-purple-100 text-purple-800">
                    Not acknowledged: {formatCurrency(r.unconfirmed.reduce((t, s) => t + s.amount, 0))}
                  </Badge>
                )}
                {r.overdue && <Badge variant="secondary" className="text-xs bg-red-100 text-red-800">Overdue: {formatCurrency(r.lateAmount)}</Badge>}
                {r.line.toApprove + r.line.toReceive + r.line.withAdmin === 0 && <Badge variant="secondary" className="text-xs">Nothing waiting</Badge>}
                {r.noVoucher > 0 && <Badge variant="secondary" className="text-xs bg-amber-100 text-amber-800">{r.noVoucher} missing voucher number</Badge>}
                {r.weOwe > 0 && <Link className="text-xs font-medium underline" href="/accounting?tab=vendor-payments">Pay {formatCurrency(r.weOwe)} in Acc Payables</Link>}
                {r.unconfirmed.length > 0 && <Button size="sm" variant="outline" onClick={() => askToConfirm(r)}>Ask to confirm</Button>}
                {r.toSend > 0 && <Button size="sm" variant="outline" onClick={() => remind(r)}>Remind</Button>}
              </div>
            </div>
            {openKey === r.key && (
              <div className="mt-3">
                <LedgerBook person={r.key} version={data} onChanged={onChanged} />
              </div>
            )}
          </div>
        ))}
      </CardContent>
      <Dialog open={!!reminder} onOpenChange={(o) => !o && setReminder(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reminder to {reminder?.name}</DialogTitle>
            <DialogDescription>{reminder?.note}</DialogDescription>
          </DialogHeader>
          <p className="rounded-md bg-muted/50 p-3 text-sm">{reminder?.text}</p>
          {wa
            ? <Button asChild><a href={wa} target="_blank" rel="noreferrer">Open in WhatsApp</a></Button>
            : <p className="text-sm text-amber-700">No phone number is saved for this person. Add it under Team to send WhatsApp.</p>}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

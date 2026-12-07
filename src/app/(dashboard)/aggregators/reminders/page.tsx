"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { formatCurrency, formatDate } from "@/lib/utils";

type Mode = "off" | "dry_run" | "live";
interface Row {
  id: string; statement_number: string; case_number: string | null; client_name: string | null;
  due_date: string | null; balance_due: number; backlog: boolean; signed_off: boolean;
}
interface Party {
  partyKey: string; partyName: string; decision: string; reason: string;
  totalBalance: number; overdueBalance: number; undelivered: number;
  email_to: string | null; unsignedBacklog: number; canSend: boolean;
  rows: Row[]; email: { subject: string; html: string } | null;
}
interface Preview { mode: Mode; goLiveAt: string | null; today: string; parties: Party[] }

const MODE_LABELS: Record<Mode, string> = { off: "Off", dry_run: "Dry run (digest only)", live: "Live" };

function VoRemindersInner() {
  const searchParams = useSearchParams();
  const focusParty = searchParams.get("party");
  const [role, setRole] = useState<string | null>(null);
  const [data, setData] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(focusParty);
  const [confirm, setConfirm] = useState<Party | null>(null);
  const [signOff, setSignOff] = useState<Party | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [modeChoice, setModeChoice] = useState<Mode>("off");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/vo-reminders/preview");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not load reminders");
      setData(json);
      setModeChoice(json.mode);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load reminders");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { fetch("/api/me").then((r) => r.json()).then((j) => setRole(j.role ?? null)).catch(() => setRole(null)); }, []);

  const canSend = role === "admin" || role === "manager" || role === "accounts";
  const isAdmin = role === "admin";
  const sendable = useMemo(() => (data?.parties ?? []).filter((p) => p.canSend), [data]);

  async function post(url: string, body: unknown): Promise<{ ok: boolean; json: Record<string, unknown> }> {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, json };
  }

  async function doSend(p: Party) {
    setBusy(true);
    const { ok, json } = await post("/api/vo-reminders/send", { partyKey: p.partyKey, invoiceCount: p.rows.length, totalBalance: p.totalBalance });
    setBusy(false);
    setConfirm(null);
    if (ok) toast.success(`Reminder sent to ${p.partyName}`);
    else toast.error(String(json.error ?? "The reminder was not sent"));
    void load();
  }

  async function doSignOff(p: Party) {
    setBusy(true);
    const { ok, json } = await post("/api/vo-reminders/approve-backlog", { partyKey: p.partyKey, note });
    setBusy(false);
    if (ok) { toast.success("Older invoices signed off. Nothing was sent."); setSignOff(null); setNote(""); }
    else toast.error(String(json.error ?? "Could not sign off"));
    void load();
  }

  async function saveMode() {
    setBusy(true);
    const { ok, json } = await post("/api/vo-reminders/settings", { mode: modeChoice });
    setBusy(false);
    if (ok) toast.success(`Reminder mode set to ${MODE_LABELS[modeChoice]}`);
    else toast.error(String(json.error ?? "Could not save the mode"));
    void load();
  }

  return (
    <div className="space-y-6 p-6">
      <PageBreadcrumb current={{ label: "Payment reminders" }} fallbackParent={{ href: "/aggregators", label: "Aggregators" }} />
      <div>
        <h1 className="text-2xl font-semibold">Virtual Office payment reminders</h1>
        <p className="text-sm text-muted-foreground">
          One email per billed party covering all of its unpaid invoices, with a statement of account attached. Nothing here sends until you confirm.
        </p>
      </div>

      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {data && (
        <>
          <div className="flex flex-wrap items-end gap-4 rounded-lg border p-4">
            <div>
              <div className="text-xs text-muted-foreground">Automatic reminders</div>
              <div className="font-medium">{MODE_LABELS[data.mode]}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Go-live date</div>
              <div className="font-medium">{data.goLiveAt ? formatDate(data.goLiveAt) : "Not set"}</div>
            </div>
            {isAdmin && (
              <div className="ml-auto flex items-end gap-2">
                <Select value={modeChoice} onValueChange={(v) => setModeChoice(v as Mode)}>
                  <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(MODE_LABELS) as Mode[]).map((m) => <SelectItem key={m} value={m}>{MODE_LABELS[m]}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button onClick={saveMode} disabled={busy || modeChoice === data.mode}>Save mode</Button>
              </div>
            )}
          </div>
          {isAdmin && modeChoice === "live" && data.mode !== "live" && (
            <p className="text-sm text-amber-700">
              Going live {data.goLiveAt ? "keeps" : "sets"} the go-live date {data.goLiveAt ? formatDate(data.goLiveAt) : "to now"}. Invoices created before it wait for sign-off per party.
            </p>
          )}

          <p className="text-sm text-muted-foreground">
            {data.parties.length} billed parties, {sendable.length} can be sent now. Today is {formatDate(data.today)}.
          </p>

          <div className="divide-y rounded-lg border">
            {data.parties.map((p) => (
              <div key={p.partyKey} className={p.partyKey === focusParty ? "bg-amber-50" : ""}>
                <button className="flex w-full items-center gap-4 p-4 text-left" onClick={() => setOpen(open === p.partyKey ? null : p.partyKey)}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{p.partyName}</div>
                    <div className="text-xs text-muted-foreground">{p.email_to ?? "No email on file"} · {p.rows.length} invoice{p.rows.length === 1 ? "" : "s"}</div>
                  </div>
                  <div className="text-right text-sm">
                    <div>{formatCurrency(p.totalBalance)}</div>
                    <div className="text-xs text-red-600">{formatCurrency(p.overdueBalance)} overdue</div>
                  </div>
                  <Badge variant={p.canSend ? "default" : "secondary"}>{p.canSend ? "Can send" : "Held"}</Badge>
                </button>

                {open === p.partyKey && (
                  <div className="space-y-3 border-t bg-muted/30 p-4">
                    <p className="text-sm">{p.reason}</p>
                    {p.undelivered > 0 && <p className="text-sm text-amber-700">{p.undelivered} invoice{p.undelivered === 1 ? " has" : "s have"} not been sent to the customer yet and will not be chased.</p>}
                    <table className="w-full text-sm">
                      <thead><tr className="text-left text-xs text-muted-foreground"><th>Invoice</th><th>Case</th><th>Due</th><th className="text-right">Balance</th><th>Note</th></tr></thead>
                      <tbody>
                        {p.rows.map((r) => (
                          <tr key={r.id}>
                            <td>{r.statement_number}</td>
                            <td>{r.case_number ?? r.client_name ?? "—"}</td>
                            <td>{r.due_date ? formatDate(r.due_date) : "—"}</td>
                            <td className="text-right">{formatCurrency(r.balance_due)}</td>
                            <td className="text-xs text-muted-foreground">{r.backlog ? (r.signed_off ? "Older, signed off" : "Older, needs sign-off") : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {p.email && (
                      <details>
                        <summary className="cursor-pointer text-sm font-medium">Email preview: {p.email.subject}</summary>
                        <iframe title="Email preview" className="mt-2 h-96 w-full rounded border bg-white" sandbox="" srcDoc={p.email.html} />
                      </details>
                    )}
                    <div className="flex gap-2">
                      {canSend && <Button disabled={!p.canSend || busy} onClick={() => setConfirm(p)}>Send reminder now</Button>}
                      {isAdmin && p.unsignedBacklog > 0 && (
                        <Button variant="outline" disabled={busy} onClick={() => { setSignOff(p); setNote(""); }}>
                          Sign off {p.unsignedBacklog} older invoice{p.unsignedBacklog === 1 ? "" : "s"}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))}
            {data.parties.length === 0 && <p className="p-4 text-sm text-muted-foreground">Nothing is waiting for payment.</p>}
          </div>
        </>
      )}

      <Dialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send this reminder?</DialogTitle>
            <DialogDescription>
              One email to {confirm?.partyName} ({confirm?.email_to}) covering {confirm?.rows.length} invoice{confirm?.rows.length === 1 ? "" : "s"}, total {confirm ? formatCurrency(confirm.totalBalance) : ""}, with a statement of account attached.
              {data?.mode !== "live" ? " Outside production the mail goes to the test inbox, not the customer." : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)} disabled={busy}>Cancel</Button>
            <Button onClick={() => confirm && doSend(confirm)} disabled={busy}>{busy ? "Sending…" : "Send"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!signOff} onOpenChange={(o) => { if (!o) setSignOff(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sign off older invoices</DialogTitle>
            <DialogDescription>
              {signOff?.unsignedBacklog} invoice{signOff?.unsignedBacklog === 1 ? "" : "s"} of {signOff?.partyName} were raised before the go-live date. Signing off lets the reminders include them. Nothing is sent now.
            </DialogDescription>
          </DialogHeader>
          <Input placeholder="Why is this safe to chase? (at least 5 characters)" value={note} onChange={(e) => setNote(e.target.value)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setSignOff(null)} disabled={busy}>Cancel</Button>
            <Button onClick={() => signOff && doSignOff(signOff)} disabled={busy || note.trim().length < 5}>Sign off</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// useSearchParams needs a Suspense boundary or the production build fails to prerender.
export default function VoRemindersPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading…</p>}>
      <VoRemindersInner />
    </Suspense>
  );
}

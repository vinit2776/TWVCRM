"use client";

// Finished petty cash, read a month and a page at a time, and one search across all months.

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFetch } from "@/hooks/use-fetch";
import { PC_PAGE_SIZE, monthLabel, shiftMonth, type PcSearchRow } from "@/lib/petty-cash-history";
import { PC_LINE_KIND_LABELS, canHandleCash, todayIST, type PcLineKind, type PcSlip } from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";
import { BoxSpends } from "./box-spend";
import { CancelHandover, ReopenLine } from "./corrections";
import { VoucherFill, type SlipViewer } from "./shared";
import { SlipCard } from "./slip-card";

interface Page<T> { data: T[]; total: number }

/** One page of the history route. `version` changes whenever the slips are re-read. */
function useHistory<T, E = object>(params: Record<string, string | number>, version: unknown, enabled = true) {
  const res = useFetch<(Page<T> & E) | null>("/api/petty-cash/slips/history", {
    params, enabled, initialData: null,
    select: (json) => json as unknown as Page<T> & E,
  });
  const { refetch } = res;
  useEffect(() => { if (enabled) refetch(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  return res;
}

function useMonth() {
  const [month, set] = useState(() => todayIST().slice(0, 7));
  const [page, setPage] = useState(1);
  return { month, page, setPage, setMonth: (m: string) => { set(m); setPage(1); } };
}

function MonthPicker({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="outline" aria-label="Previous month" onClick={() => onChange(shiftMonth(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
      <span className="min-w-[130px] text-center text-sm font-medium">{monthLabel(month)}</span>
      <Button size="sm" variant="outline" aria-label="Next month" disabled={month >= todayIST().slice(0, 7)} onClick={() => onChange(shiftMonth(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
    </div>
  );
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.ceil(total / PC_PAGE_SIZE);
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-2 pt-2 text-sm">
      <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <span className="text-muted-foreground">Page {page} of {pages} · {total} entries</span>
      <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
const failed = (error: string) => <p className="text-sm text-red-600">Could not load this: {error}</p>;

/* ─────────────── Search ─────────────── */

const LINE_STATE: Record<string, [string, string]> = {
  draft: ["Not sent", "bg-orange-100 text-orange-800"],
  sent: ["To check", "bg-blue-100 text-blue-800"],
  accepted: ["Approved", "bg-green-100 text-green-800"],
  sent_back: ["Rejected", "bg-red-100 text-red-800"],
};
const SLIP_STATE: Record<string, [string, string]> = {
  waiting_admin: ["Waiting for admin", "bg-amber-100 text-amber-800"],
  ready: ["Approved", "bg-blue-100 text-blue-800"],
  with_person: ["Waiting on staff", "bg-amber-100 text-amber-800"],
  sent: ["To check", "bg-blue-100 text-blue-800"],
  to_repay: ["To pay back", "bg-blue-100 text-blue-800"],
  cleared: ["Cleared", "bg-green-100 text-green-800"],
  rejected: ["Rejected", "bg-red-100 text-red-800"],
  cancelled: ["Cancelled", "bg-gray-100 text-gray-600"],
};

/** Search box; results from every month appear under it while something is typed. */
export function PettySearch({ scope, version, onChanged }: { scope: "mine" | "all"; version: unknown; onChanged: () => void }) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => { setQ(text.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [text]);
  const on = q.length >= 2;
  // useFetch does not encode, so "&" or "#" in the text would otherwise cut it short.
  const { data, loading, error } = useHistory<PcSearchRow>({ view: "search", scope, q: encodeURIComponent(q), page }, version, on);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input className="pl-9 pr-9" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search petty cash"
          placeholder={scope === "all" ? "Search slip no, person, head, reference, amount…" : "Search your slips, bills, reference, amount…"} />
        {text && (
          <button type="button" aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2" onClick={() => { setText(""); setQ(""); }}>
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      {on && (
        <Card>
          <CardContent className={`pt-4 ${loading ? "opacity-60" : ""}`}>
            {error ? failed(error) : !data ? <Note>Searching…</Note> : !data.data.length ? <Note>Nothing matches “{q}”.</Note> : (
              <div className="divide-y">
                <p className="pb-2 text-xs text-muted-foreground">{data.total} found, all months. Press one to open its slip.</p>
                {data.data.map((r) => {
                  const state = r.slip_status === "cancelled" || !r.line_status ? SLIP_STATE[r.slip_status] : LINE_STATE[r.line_status];
                  return (
                    <button key={r.line_id ?? r.slip_id} type="button" onClick={() => setOpenId(r.slip_id)}
                      className="flex w-full flex-wrap items-start justify-between gap-2 py-2 text-left text-sm hover:bg-muted/50">
                      <span>
                        <span className="font-medium">{r.description ?? r.purpose}</span>
                        <span className="block text-xs text-muted-foreground">
                          {formatDate(r.slip_date)} · {r.slip_number} · {r.person_name}{r.head_name ? ` · ${r.head_name}` : ""}{r.voucher_no ? ` · Tally ${r.voucher_no}` : ""}
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        {state && <Badge variant="secondary" className={`text-xs ${state[1]}`}>{state[0]}</Badge>}
                        <strong>{formatCurrency(r.amount)}</strong>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {data && <Pager page={page} total={data.total} onPage={setPage} />}
          </CardContent>
        </Card>
      )}
      {openId && <SlipDialog id={openId} mine={scope === "mine"} onClose={() => setOpenId(null)} onChanged={onChanged} />}
    </div>
  );
}

function SlipDialog({ id, mine, onClose, onChanged }: { id: string; mine: boolean; onClose: () => void; onChanged: () => void }) {
  const { data, error, refetch } = useFetch<{ data: PcSlip; viewer: SlipViewer; today: string } | null>(`/api/petty-cash/slips/${id}`, {
    initialData: null, select: (json) => json as unknown as { data: PcSlip; viewer: SlipViewer; today: string },
  });
  const changed = () => { refetch(); onChanged(); };
  const slip = data?.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{slip ? `${slip.slip_number} · ${slip.person_name}` : "Slip"}</DialogTitle></DialogHeader>
        {error ? failed(error) : !slip || !data ? <Note>Opening…</Note> : slip.kind === "box" ? (
          <BoxSpends slips={[slip]} onChanged={changed} />
        ) : (
          <div className="space-y-2">
            <SlipCard slip={slip} viewer={data.viewer} today={data.today} onChanged={changed} mine={mine} />
            {!mine && (
              <>
                {/* Only lines that can still be reopened. */}
                {!slip.paid_back_at && slip.lines.filter((l) => l.status === "accepted").map((l) => (
                  <div key={l.id} className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
                    <span>{l.description} · {formatCurrency(l.amount)}</span>
                    <ReopenLine slip={slip} line={l} viewer={data.viewer} onChanged={changed} />
                  </div>
                ))}
                <CancelHandover slip={slip} viewer={data.viewer} onChanged={changed} />
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ─────────────── Accounted, by month ─────────────── */

export function AccountedHistory({ viewer, version, onChanged }: { viewer: SlipViewer; version: unknown; onChanged: () => void }) {
  const { month, setMonth, page, setPage } = useMonth();
  const { data, loading, error } = useHistory<PcSearchRow, { heads: { name: string; total: number }[] }>({ view: "accounted", month, page }, version);
  return (
    <div className={`space-y-3 ${loading ? "opacity-60" : ""}`}>
      <MonthPicker month={month} onChange={setMonth} />
      {error ? failed(error) : !data ? <Note>Loading…</Note> : !data.data.length ? <Note>Nothing was accepted for {monthLabel(month)}.</Note> : (
        <>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">By accounting head, whole month</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              {data.heads.map((h) => <div key={h.name} className="flex justify-between"><span>{h.name}</span><strong>{formatCurrency(h.total)}</strong></div>)}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="pb-2 font-medium">Slip</th><th className="pb-2 font-medium">Person</th><th className="pb-2 font-medium">For</th>
                    <th className="pb-2 font-medium">Head</th><th className="pb-2 font-medium">Proof</th><th className="pb-2 font-medium">Tally</th>
                    <th className="pb-2 font-medium text-right">Amount</th><th className="pb-2" />
                  </tr>
                </thead>
                <tbody>
                  {data.data.map((r) => (
                    <tr key={r.line_id} className="border-b last:border-0">
                      <td className="py-2 whitespace-nowrap">{r.slip_number}<span className="block text-xs text-muted-foreground">{formatDate(r.slip_date)}</span></td>
                      <td className="py-2">{r.person_name}</td>
                      <td className="py-2">{r.description}</td>
                      <td className="py-2">{r.head_name}</td>
                      <td className="py-2">{PC_LINE_KIND_LABELS[r.line_kind as PcLineKind]}</td>
                      <td className="py-2">{r.voucher_no ?? (r.line_kind === "return" ? "—"
                        : canHandleCash(viewer.role) && r.line_id ? <VoucherFill compact lineId={r.line_id} onChanged={onChanged} />
                        : <span className="text-amber-700">missing</span>)}</td>
                      <td className="py-2 text-right font-medium">{formatCurrency(r.amount)}</td>
                      <td className="py-2 text-right">
                        {r.paid_back_at && !r.voucher_no && <span className="text-xs text-muted-foreground">paid back</span>}
                        <ReopenLine viewer={viewer} onChanged={onChanged}
                          slip={{ id: r.slip_id, kind: r.slip_kind, person_id: r.person_id, paid_back_at: r.paid_back_at }}
                          line={{ id: r.line_id!, description: r.description ?? "", voucher_no: r.voucher_no }} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pager page={page} total={data.total} onPage={setPage} />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

/* ─────────────── Spent from box, by month ─────────────── */

export function BoxSpendHistory({ version, onChanged }: { version: unknown; onChanged: () => void }) {
  const { month, setMonth, page, setPage } = useMonth();
  const { data, loading, error } = useHistory<PcSlip>({ view: "box", month, page }, version);
  return (
    <div className={`space-y-3 ${loading ? "opacity-60" : ""}`}>
      <MonthPicker month={month} onChange={setMonth} />
      {error ? failed(error) : !data ? <Note>Loading…</Note> : (
        <>
          <BoxSpends slips={data.data} onChanged={onChanged} emptyText={`Nothing was spent straight from the box in ${monthLabel(month)}.`} />
          <Pager page={page} total={data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}

/* ─────────────── Your past slips, by month ─────────────── */

export function PastSlips({ viewer, today, version, onChanged }: { viewer: SlipViewer; today: string; version: unknown; onChanged: () => void }) {
  const { month, setMonth, page, setPage } = useMonth();
  const { data, loading, error } = useHistory<PcSlip>({ view: "past", month, page }, version);
  return (
    <div className={`space-y-3 ${loading ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">Finished slips</p>
        <MonthPicker month={month} onChange={setMonth} />
      </div>
      {error ? failed(error) : !data ? <Note>Loading…</Note> : !data.data.length ? <Note>Nothing finished for {monthLabel(month)}.</Note> : (
        <>
          {data.data.map((s) => <SlipCard key={s.id} slip={s} viewer={viewer} today={today} onChanged={onChanged} mine />)}
          <Pager page={page} total={data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}

/* ─────────────── Box history, by month ─────────────── */

interface LedgerRow { seq: number; amount: number; balance_after: number; description: string; created_at: string }

export function BoxLedger({ version }: { version: unknown }) {
  const { month, setMonth, page, setPage } = useMonth();
  const { data, loading, error } = useHistory<LedgerRow, { opening: number; closing: number }>({ view: "ledger", month, page }, version);
  return (
    <div className={`space-y-2 ${loading ? "opacity-60" : ""}`}>
      <MonthPicker month={month} onChange={setMonth} />
      {error ? failed(error) : !data ? <Note>Loading…</Note> : (
        <>
          <p className="text-sm">Opening <strong>{formatCurrency(data.opening)}</strong> · closing <strong>{formatCurrency(data.closing)}</strong></p>
          {!data.data.length ? <Note>No cash went in or out in {monthLabel(month)}.</Note> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1">What</th><th className="text-right">In / out</th><th className="text-right">Balance</th></tr></thead>
                <tbody>
                  {data.data.map((e) => (
                    <tr key={e.seq} className="border-t">
                      <td className="py-1.5 pr-2">{e.description}<span className="block text-xs text-muted-foreground">{formatDate(e.created_at)}</span></td>
                      <td className="text-right whitespace-nowrap">{e.amount > 0 ? "+" : "−"}{formatCurrency(Math.abs(e.amount))}</td>
                      <td className="text-right font-medium whitespace-nowrap">{formatCurrency(e.balance_after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager page={page} total={data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}

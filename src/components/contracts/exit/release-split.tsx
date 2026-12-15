"use client";

/** Where the deposit left after charges goes: refund, another customer, or kept. */

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCurrency } from "@/lib/utils";

export interface LeadOption { id: string; first_name: string | null; last_name: string | null; company: string | null }

export interface ReleaseChoice {
  refund: string;
  transfer: string;
  to: LeadOption | null;
  reason: string;
  proof: File | null;
}

export const EMPTY_RELEASE: ReleaseChoice = { refund: "", transfer: "", to: null, reason: "", proof: null };

const leadLabel = (l: LeadOption) => {
  const person = `${l.first_name ?? ""} ${l.last_name ?? ""}`.trim();
  return l.company ? `${l.company}${person ? ` (${person})` : ""}` : person || "Customer";
};

export function ReleaseSplitFields({ free, kept, value, onChange }: {
  /** Deposit left after charges. */
  free: number;
  /** What stays with this customer under the current choice. */
  kept: number;
  value: ReleaseChoice;
  onChange: (next: ReleaseChoice) => void;
}) {
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<LeadOption[]>([]);
  const set = (patch: Partial<ReleaseChoice>) => onChange({ ...value, ...patch });
  const moving = Number(value.transfer) > 0;

  useEffect(() => {
    if (value.to || search.trim().length < 2) { setOptions([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/leads?search=${encodeURIComponent(search.trim())}&limit=8`, { signal: controller.signal })
        .then((r) => r.json())
        .then((j) => setOptions((j.data ?? []) as LeadOption[]))
        .catch(() => {});
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, value.to]);

  return (
    <div className="space-y-3">
      <p className="text-xs font-medium">Where does the {formatCurrency(free)} go? Anything you don&apos;t enter below is kept for this customer.</p>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="rel-refund" className="text-xs">Refund to the customer</Label>
          <div className="flex gap-1">
            <Input id="rel-refund" type="number" min="0" step="0.01" placeholder="0" value={value.refund} onChange={(e) => set({ refund: e.target.value })} />
            <Button type="button" size="sm" variant="outline" onClick={() => set({ refund: String(free), transfer: "" })}>All</Button>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="rel-transfer" className="text-xs">Move to another customer</Label>
          <Input id="rel-transfer" type="number" min="0" step="0.01" placeholder="0" value={value.transfer} onChange={(e) => set({ transfer: e.target.value })} />
        </div>
      </div>

      {moving && (
        <div className="space-y-2 rounded-md border bg-slate-50 p-3">
          <div className="space-y-1">
            <Label htmlFor="rel-to" className="text-xs">Receiving customer (must already have a contract)</Label>
            {value.to ? (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-white px-3 py-1.5 text-sm">
                <span>{leadLabel(value.to)}</span>
                <Button type="button" variant="ghost" size="sm" className="h-6 text-xs" onClick={() => { set({ to: null }); setSearch(""); }}>Change</Button>
              </div>
            ) : (
              <>
                <Input id="rel-to" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by company or name" />
                {options.length > 0 && (
                  <div className="divide-y rounded-md border bg-white">
                    {options.map((l) => (
                      <button key={l.id} type="button" className="block w-full px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => set({ to: l })}>
                        {leadLabel(l)}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="rel-reason" className="text-xs">Reason</Label>
            <Input id="rel-reason" value={value.reason} onChange={(e) => set({ reason: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="rel-proof" className="text-xs">Customer&apos;s letter or email (optional)</Label>
            <Input id="rel-proof" type="file" accept="image/*,application/pdf" onChange={(e) => set({ proof: e.target.files?.[0] ?? null })} />
          </div>
        </div>
      )}

      <div className="flex justify-between text-sm font-medium"><span>Kept for this customer</span><span>{formatCurrency(kept)}</span></div>
    </div>
  );
}

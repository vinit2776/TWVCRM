"use client";

import { useState } from "react";
import { Search, Wallet, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { TallyInboxClient } from "@/components/accounting/tally-inbox-client";
import { DepositAccountingInbox } from "@/components/accounting/deposit-accounting-inbox";
import { InboxSearchResultsList } from "@/components/accounting/inbox-search";
import type { InboxTarget } from "@/lib/inbox-search";

interface Props {
  flagEnabled: boolean;
  currentUserRole: string;
  initialTab?: TopTab;
  depositStatus?: "open" | "closed";
  depositSearch?: string;
}

type TopTab = "billing" | "deposits";

/**
 * Top-level tab switch for the Tally Inbox page. "Billing Handoff" is the
 * existing GST-invoice worklist, gated by tally_handoff_v2_enabled.
 * "Deposits" tracks security-deposit + top-up accounting and is
 * intentionally NOT gated by that flag — reconciling deposits against
 * Tally has nothing to do with the GST handoff flow.
 */
export function InboxTabs({ flagEnabled, currentUserRole, initialTab = "billing", depositStatus, depositSearch }: Props) {
  const [tab, setTab] = useState<TopTab>(initialTab);
  const [depositOpenCount, setDepositOpenCount] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  // The search result last opened. The nonce remounts the list so the same result can be picked twice.
  const [picked, setPicked] = useState<{ target: InboxTarget; nonce: number } | null>(null);
  const searching = query.trim().length >= 2;

  const open = (target: InboxTarget) => {
    setPicked((p) => ({ target, nonce: (p?.nonce ?? 0) + 1 }));
    setTab(target.tab);
    setQuery("");
  };
  const billing = picked?.target.tab === "billing" ? picked.target : undefined;
  const deposit = picked?.target.tab === "deposits" ? picked.target : undefined;

  return (
    <div>
      <div className="relative mb-4">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          placeholder="Search the whole Tally Inbox: name, company, phone, invoice, booking, proposal or contract number…"
          aria-label="Search the whole Tally Inbox"
          className="w-full rounded-lg border py-2 pl-9 pr-9 text-sm focus:outline-none focus:ring-2 focus:ring-ring/30"
        />
        {query && (
          <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {searching && (
        <InboxSearchResultsList term={query.trim()} currentUserRole={currentUserRole} onPick={open} />
      )}
      {/* Hidden, not unmounted, so a half-filled upload form survives a search. */}
      <div className={searching ? "hidden" : undefined}>
      <div className="flex items-center gap-2 mb-6 border-b">
        <button
          onClick={() => { setTab("billing"); setPicked(null); }}
          className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
            tab === "billing"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Billing Handoff
        </button>
        <button
          onClick={() => { setTab("deposits"); setPicked(null); }}
          className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors flex items-center gap-1.5 ${
            tab === "deposits"
              ? "border-violet-500 text-violet-700"
              : "border-transparent text-muted-foreground hover:text-violet-700"
          }`}
        >
          <Wallet className="h-3.5 w-3.5" />
          Deposits
          {depositOpenCount !== null && depositOpenCount > 0 && (
            <Badge className="bg-violet-100 text-violet-700 hover:bg-violet-100 h-5 px-1.5 text-[11px]">
              {depositOpenCount}
            </Badge>
          )}
        </button>
      </div>

      {tab === "billing" ? (
        !flagEnabled ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-medium mb-1">Tally handoff v2 is not enabled.</p>
            <p>
              An admin can enable it via Admin → Settings →{" "}
              <code className="font-mono text-xs bg-amber-100 px-1 py-0.5 rounded">
                tally_handoff_v2_enabled
              </code>
              . Until then this page is a placeholder.
            </p>
          </div>
        ) : (
          <TallyInboxClient key={billing ? picked!.nonce : "list"} start={billing} />
        )
      ) : (
        <DepositAccountingInbox
          key={deposit ? picked!.nonce : "list"}
          currentUserRole={currentUserRole}
          onOpenCountChange={setDepositOpenCount}
          initialTab={deposit?.status ?? depositStatus}
          initialSearch={deposit?.search ?? depositSearch}
        />
      )}
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export interface AttachTarget {
  id: string;
  label: string;
  account_number: string;
}

/**
 * Tags bills that were never given an account with one that already has a pre-approval.
 * The pre-approval itself is left as it is.
 */
export function AttachToAccount({
  billIds,
  accounts,
  onDone,
  buttonLabel,
}: {
  billIds: string[];
  accounts: AttachTarget[];
  onDone: () => void;
  buttonLabel: string;
}) {
  const [accountId, setAccountId] = useState(accounts.length === 1 ? accounts[0].id : "");
  const [busy, setBusy] = useState(false);
  if (accounts.length === 0) return null;

  const attach = async () => {
    if (!accountId) return toast.error("Choose the account first");
    setBusy(true);
    const res = await fetch("/api/procurement/pre-approvals/attach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: accountId, bill_ids: billIds }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      toast.error(typeof json.error === "string" ? json.error : "Could not attach");
      return;
    }
    toast.success(`${json.data.attached} bill${json.data.attached === 1 ? "" : "s"} attached to the account`);
    onDone();
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={accountId} onValueChange={setAccountId}>
        <SelectTrigger className="h-8 w-56"><SelectValue placeholder="Attach to account" /></SelectTrigger>
        <SelectContent>
          {accounts.map((a) => (
            <SelectItem key={a.id} value={a.id}>{a.account_number} · {a.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={attach}>
        {busy && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
        {buttonLabel}
      </Button>
    </div>
  );
}

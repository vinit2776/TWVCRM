"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  PROCUREMENT_DEPARTMENT_LABELS,
  RECURRING_BILL_RULE_STATUS_LABELS,
  RECURRING_BILL_RULE_STATUS_COLORS,
  PAYMENT_BATCH_TYPE_LABELS,
} from "@/lib/constants";
import type { RecurringBillRule, VendorBillingAccount } from "@/types";

export function VendorRecurringBillsTab({ vendorId, isAdmin }: { vendorId: string; isAdmin: boolean }) {
  const [rules, setRules] = useState<RecurringBillRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [accounts, setAccounts] = useState<VendorBillingAccount[]>([]);
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    const [rulesRes, accountsRes] = await Promise.all([
      fetch(`/api/procurement/vendors/${vendorId}/recurring-bill-rules`),
      fetch(`/api/procurement/vendors/${vendorId}/billing-accounts`),
    ]);
    if (accountsRes.ok) setAccounts((await accountsRes.json()).data ?? []);
    if (rulesRes.ok) setRules((await rulesRes.json()).data ?? []);
    setLoading(false);
  }, [vendorId]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const accountName = (id?: string | null) => {
    const a = accounts.find((x) => x.id === id);
    return a ? `${a.account_number} · ${a.label}` : null;
  };

  async function handlePauseResume(rule: RecurringBillRule) {
    setBusyRuleId(rule.id);
    const action = rule.status === "active" ? "pause" : "resume";
    const res = await fetch(`/api/procurement/vendors/${vendorId}/recurring-bill-rules/${rule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const json = await res.json();
    setBusyRuleId(null);
    if (!res.ok) {
      toast.error(json.error ?? "Failed to update rule");
      return;
    }
    toast.success(action === "pause" ? "Rule paused" : "Rule resumed");
    fetchAll();
  }

  if (loading) {
    return <div className="text-sm text-muted-foreground py-8 text-center">Loading recurring bill rules…</div>;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground max-w-2xl">
        Pre-approval is set for one account at a time: tick the option when approving one of its bills.
        A vendor as a whole is never pre-approved.
      </p>
      {isAdmin && rules.some((r) => r.status === "active" && !r.account_id) && (
        <Link href="/procurement/pre-approvals" className="inline-block text-sm font-medium text-amber-800 underline">
          Map the account number so this pre-approval applies again
        </Link>
      )}

      {rules.length === 0 ? (
        <div className="text-sm text-muted-foreground py-8 text-center">No recurring bill rules yet.</div>
      ) : (
        <div className="space-y-2">
          {rules.map((rule) => (
            <Card key={rule.id}>
              <CardContent className="py-4 flex items-center justify-between gap-4 flex-wrap">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm">
                      {accountName(rule.account_id) ?? PROCUREMENT_DEPARTMENT_LABELS[rule.department] ?? rule.department}
                    </span>
                    {!rule.account_id && (
                      <Badge variant="outline" className="text-xs">No account number, not in use</Badge>
                    )}
                    <Badge className={RECURRING_BILL_RULE_STATUS_COLORS[rule.status]}>
                      {RECURRING_BILL_RULE_STATUS_LABELS[rule.status]}
                    </Badge>
                    {!rule.first_bill_id && (
                      <Badge variant="outline" className="text-xs">
                        Awaiting first-bill confirmation
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {formatCurrency(rule.expected_amount)} / {rule.billing_cycle} · tolerance ±{rule.tolerance_percent}% ·
                    cap {formatCurrency(rule.max_auto_approve_amount)} · batch{" "}
                    {PAYMENT_BATCH_TYPE_LABELS[rule.default_batch_type] ?? rule.default_batch_type}
                  </div>
                  {rule.anchor_bill && (
                    <div className="text-xs text-muted-foreground mt-0.5">
                      Anchored to {rule.anchor_bill.bill_number} ({formatDate(rule.anchor_bill.invoice_date)})
                    </div>
                  )}
                </div>
                {isAdmin && (rule.account_id || rule.status === "active") && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busyRuleId === rule.id}
                    onClick={() => handlePauseResume(rule)}
                  >
                    {rule.status === "active" ? "Pause" : "Resume"}
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

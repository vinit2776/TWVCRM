"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { agreementFixes, type AgreementFixTarget } from "@/lib/agreement-fixes";

export type AgreementFixTab = "documents" | "compliance" | "billing";

/** Buttons and error toasts that take the user to where the problem is fixed. */
export function useAgreementFixes(caseId: string, onOpenTab?: (tab: AgreementFixTab) => void) {
  const router = useRouter();

  const go = (target: AgreementFixTarget) => {
    if (target === "address") router.push(`/cases/${caseId}/edit#client-address`);
    else if (target === "printing" || target === "clause") {
      const id = target === "printing" ? "printing-and-dates" : "special-clause";
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else onOpenTab?.(target);
  };

  const fixButtons = (message: string | null | undefined, onBeforeGo?: () => void) => {
    const fixes = agreementFixes(message);
    if (fixes.length === 0) return null;
    return (
      <div className="mt-2 flex flex-wrap gap-2">
        {fixes.map((fix) => (
          <Button key={fix.target} type="button" size="sm" variant="outline" onClick={() => { onBeforeGo?.(); go(fix.target); }}>
            {fix.label}
          </Button>
        ))}
      </div>
    );
  };

  const showError = (message: string) => {
    const [fix] = agreementFixes(message);
    toast.error(message, fix ? { duration: 10000, action: { label: fix.label, onClick: () => go(fix.target) } } : undefined);
  };

  return { fixButtons, showError };
}

"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useCurrentUser } from "@/providers/current-user-provider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BarChart3, HandCoins, ReceiptText } from "lucide-react";
import { SpendApprovals } from "@/components/petty-cash/slips/approvals";
import { MyCash } from "@/components/petty-cash/slips/my-cash";
import { CashDesk } from "@/components/petty-cash/slips/cash-desk";
import { useFetch } from "@/hooks/use-fetch";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { AnalyticsTab } from "@/components/petty-cash/analytics-tab";
import { PageBreadcrumb } from "@/components/page-breadcrumb";

// Wrapped in Suspense because reading the URL (?tab=…) opens the tab a notification points to.
export default function PettyCashPage() {
  return (
    <Suspense fallback={null}>
      <PettyCashContent />
    </Suspense>
  );
}

function PettyCashContent() {
  const { user } = useCurrentUser();
  const requestedTab = useSearchParams().get("tab");
  // Accounts work from the Cash desk; their own page appears only when they hold company money
  // (or follow the claim link to it).
  // Approving a spend changes the books below, so they are read again.
  const [decided, setDecided] = useState(0);
  const isAccounts = user?.role === "accounts";
  const mine = useFetch<{ slips?: { status: string }[] } | null>("/api/petty-cash/slips", {
    params: { scope: "mine" },
    initialData: null,
    select: (json) => json as unknown as { slips?: { status: string }[] },
  });
  const holdsSomething = !!mine.data?.slips?.some((s) => !["cleared", "cancelled", "rejected"].includes(s.status));
  const showMine = !isAccounts || holdsSomething || requestedTab === "my-cash";
  const handlesCash = !!user?.role && canHandleCash(user.role);
  const tabs = [...(showMine ? ["my-cash"] : []), ...(handlesCash ? ["cash-desk"] : []), "analytics"];
  const initialTab = requestedTab && tabs.includes(requestedTab) ? requestedTab : tabs[0];

  return (
    <div className="space-y-6">
      <PageBreadcrumb resetTo={{ label: "Petty Cash" }} />
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Petty Cash</h1>
        <p className="text-muted-foreground">
          {handlesCash
            ? "Company cash: what is in the box, who has some, and what was spent"
            : "Cash you have been given, and what you spent it on"}
        </p>
      </div>

      {(user?.role === "admin" || user?.role === "manager") && <SpendApprovals onDecided={() => setDecided((n) => n + 1)} />}

      {!user || (isAccounts && mine.loading) ? <div className="h-32 animate-pulse rounded-lg bg-muted" /> : (
      <Tabs defaultValue={initialTab}>
        <TabsList className="flex-wrap">
          {showMine && (
            <TabsTrigger value="my-cash" className="flex items-center gap-1.5">
              <ReceiptText className="h-3.5 w-3.5" />My spends
            </TabsTrigger>
          )}
          {handlesCash && (
            <TabsTrigger value="cash-desk" className="flex items-center gap-1.5">
              <HandCoins className="h-3.5 w-3.5" />Cash desk
            </TabsTrigger>
          )}
          <TabsTrigger value="analytics" className="flex items-center gap-1.5">
            <BarChart3 className="h-3.5 w-3.5" />Analytics
          </TabsTrigger>
        </TabsList>

        {showMine && (
          <TabsContent value="my-cash" className="mt-6">
            <MyCash key={decided} />
          </TabsContent>
        )}
        {handlesCash && (
          <TabsContent value="cash-desk" className="mt-6">
            <CashDesk key={decided} />
          </TabsContent>
        )}
        <TabsContent value="analytics" className="mt-6">
          <AnalyticsTab />
        </TabsContent>
      </Tabs>
      )}
    </div>
  );
}

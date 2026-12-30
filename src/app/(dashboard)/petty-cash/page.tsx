"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useCurrentUser } from "@/providers/current-user-provider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Wallet, ArrowUpCircle, ArrowDownCircle, ClipboardCheck, Users, BarChart3, HandCoins, ReceiptText } from "lucide-react";
import { MyCash } from "@/components/petty-cash/slips/my-cash";
import { CashDesk } from "@/components/petty-cash/slips/cash-desk";
import { useFetch } from "@/hooks/use-fetch";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { MyBookTab } from "@/components/petty-cash/my-book-tab";
import { RequestsTab } from "@/components/petty-cash/requests-tab";
import { EntriesTab } from "@/components/petty-cash/entries-tab";
import { ApprovalsTab } from "@/components/petty-cash/approvals-tab";
import { AllBooksTab } from "@/components/petty-cash/all-books-tab";
import { AnalyticsTab } from "@/components/petty-cash/analytics-tab";
import { PageBreadcrumb } from "@/components/page-breadcrumb";

const TAB_VALUES = ["my-cash", "cash-desk", "my-book", "requests", "entries", "approvals", "all-books", "analytics"];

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
  // Cash slips are behind a switch. Off: the old per-person book screens. On: slips replace them
  // (Analytics stays, so past spending can still be looked up).
  const slips = useFetch<{ enabled: boolean } | null>("/api/petty-cash/slips/settings", {
    initialData: null,
    select: (json) => json as unknown as { enabled: boolean },
  });
  const slipsOn = !!slips.data?.enabled;
  // Accounts work from the Cash desk; their own page appears only when they hold company money
  // (or follow the claim link to it).
  const isAccounts = user?.role === "accounts";
  const mine = useFetch<{ slips?: { status: string }[] } | null>("/api/petty-cash/slips", {
    params: { scope: "mine" },
    initialData: null,
    select: (json) => json as unknown as { slips?: { status: string }[] },
  });
  const holdsSomething = !!mine.data?.slips?.some((s) => !["cleared", "cancelled", "rejected"].includes(s.status));
  const showMine = !isAccounts || holdsSomething || requestedTab === "my-cash";
  const fallback = slipsOn ? (showMine ? "my-cash" : "cash-desk") : "my-book";
  const tabs = slipsOn ? [...(showMine ? ["my-cash"] : []), "cash-desk", "analytics"] : TAB_VALUES.filter((t) => t !== "my-cash" && t !== "cash-desk");
  const initialTab = requestedTab && tabs.includes(requestedTab) ? requestedTab : fallback;
  const userRole = user?.role ?? null;

  const canApprove = userRole && ["admin", "manager", "accounts"].includes(userRole);
  const canViewAll = userRole && ["admin", "manager", "accounts"].includes(userRole);

  return (
    <div className="space-y-6">
      <PageBreadcrumb resetTo={{ label: "Petty Cash" }} />
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Petty Cash</h1>
        <p className="text-muted-foreground">
          {slipsOn ? (userRole && canHandleCash(userRole)
            ? "Company cash: what is in the box, who has some, and what was spent"
            : "Cash you have been given, and what you spent it on") : "Manage your petty cash book, requests, and expenses"}
        </p>
      </div>

      {slips.loading || !user || (isAccounts && mine.loading) ? <div className="h-32 animate-pulse rounded-lg bg-muted" /> : (
      <Tabs defaultValue={initialTab}>
        <TabsList className="flex-wrap">
          {slipsOn && showMine && (
            <TabsTrigger value="my-cash" className="flex items-center gap-1.5">
              <ReceiptText className="h-3.5 w-3.5" />My spends
            </TabsTrigger>
          )}
          {slipsOn && userRole && canHandleCash(userRole) && (
            <TabsTrigger value="cash-desk" className="flex items-center gap-1.5">
              <HandCoins className="h-3.5 w-3.5" />Cash desk
            </TabsTrigger>
          )}
          {!slipsOn && (
            <TabsTrigger value="my-book" className="flex items-center gap-1.5">
              <Wallet className="h-3.5 w-3.5" />My Book
            </TabsTrigger>
          )}
          {!slipsOn && (
            <TabsTrigger value="requests" className="flex items-center gap-1.5">
              <ArrowUpCircle className="h-3.5 w-3.5" />Requests
            </TabsTrigger>
          )}
          {!slipsOn && (
            <TabsTrigger value="entries" className="flex items-center gap-1.5">
              <ArrowDownCircle className="h-3.5 w-3.5" />Expenses
            </TabsTrigger>
          )}
          {!slipsOn && canApprove && (
            <TabsTrigger value="approvals" className="flex items-center gap-1.5">
              <ClipboardCheck className="h-3.5 w-3.5" />Approvals
            </TabsTrigger>
          )}
          {!slipsOn && canViewAll && (
            <TabsTrigger value="all-books" className="flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" />All Books
            </TabsTrigger>
          )}
          <TabsTrigger value="analytics" className="flex items-center gap-1.5">
            <BarChart3 className="h-3.5 w-3.5" />Analytics
          </TabsTrigger>
        </TabsList>

        {slipsOn && showMine && (
          <TabsContent value="my-cash" className="mt-6">
            <MyCash />
          </TabsContent>
        )}
        {slipsOn && userRole && canHandleCash(userRole) && (
          <TabsContent value="cash-desk" className="mt-6">
            <CashDesk />
          </TabsContent>
        )}
        {!slipsOn && (
          <TabsContent value="my-book" className="mt-6">
            <MyBookTab />
          </TabsContent>
        )}
        {!slipsOn && (
          <TabsContent value="requests" className="mt-6">
            <RequestsTab />
          </TabsContent>
        )}
        {!slipsOn && (
          <TabsContent value="entries" className="mt-6">
            <EntriesTab />
          </TabsContent>
        )}
        {!slipsOn && canApprove && (
          <TabsContent value="approvals" className="mt-6">
            <ApprovalsTab userRole={userRole!} />
          </TabsContent>
        )}
        {!slipsOn && canViewAll && (
          <TabsContent value="all-books" className="mt-6">
            <AllBooksTab />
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

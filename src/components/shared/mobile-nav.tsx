"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Users,
  ClipboardCheck,
  MoreHorizontal,
} from "lucide-react";
import { useCurrentUser } from "@/providers/current-user-provider";
import { useWaitingForMe } from "@/hooks/use-waiting-for-me";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui-store";

const mobileNavItems = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/leads", label: "Leads", icon: Users },
];

export function MobileNav() {
  const pathname = usePathname();
  const { toggleSidebar } = useUiStore();
  const { user } = useCurrentUser();
  const isApprover = user?.role === "admin" || user?.role === "manager" || user?.role === "sales_rep";
  const waiting = useWaitingForMe(isApprover);
  const approvalsActive = pathname === "/approvals" || pathname.startsWith("/approvals/");

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-50 border-t bg-background lg:hidden">
      <div className="flex items-center justify-around py-2">
        {mobileNavItems.map((item) => {
          const isActive =
            pathname === item.href || pathname.startsWith(item.href + "/");
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex flex-col items-center gap-0.5 px-3 py-1 text-xs transition-colors",
                isActive
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <item.icon className="h-5 w-5" />
              <span>{item.label}</span>
            </Link>
          );
        })}
        {isApprover && (
          <Link
            href="/approvals"
            className={cn(
              "relative flex flex-col items-center gap-0.5 px-3 py-1 text-xs transition-colors",
              approvalsActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <span className="relative">
              <ClipboardCheck className="h-5 w-5" />
              {waiting.count > 0 && (
                <span
                  className={cn(
                    "absolute -right-2 -top-1.5 min-w-4 rounded-full px-1 text-center text-[10px] font-bold leading-4 text-white",
                    waiting.lateCount > 0 ? "bg-red-600" : "bg-amber-600"
                  )}
                >
                  {waiting.count > 99 ? "99+" : waiting.count}
                </span>
              )}
            </span>
            <span>Approvals</span>
          </Link>
        )}
        <button
          onClick={toggleSidebar}
          className="flex flex-col items-center gap-0.5 px-3 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          <MoreHorizontal className="h-5 w-5" />
          <span>More</span>
        </button>
      </div>
    </nav>
  );
}

"use client";

import { Link2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { approvalLink } from "@/lib/approval-link";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

/** Copies a link that opens this one request on the Approvals page, to paste into a message. */
export function CopyLinkButton({ item, compact = false }: { item: WaitingItem; compact?: boolean }) {
  async function copy() {
    const url = approvalLink(window.location.origin, item);
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      toast.error(`Could not copy. The link is ${url}`);
    }
  }
  return (
    <Button size="sm" variant="ghost" className={`${compact ? "h-9 text-[13px]" : "h-8 text-xs"} text-muted-foreground`} onClick={copy}>
      <Link2 className="mr-1 h-3.5 w-3.5" />Copy link
    </Button>
  );
}

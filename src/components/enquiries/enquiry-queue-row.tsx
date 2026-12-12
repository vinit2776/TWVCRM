"use client";

import { usePathname, useRouter } from "next/navigation";
import { useLeadsHomeV2 } from "@/hooks/use-leads-home-v2";
import { checkPanelHref } from "@/lib/enquiry-panel";
import { Check, UserCheck, X, RefreshCw, Ban, Phone } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEnquiryNotifications } from "@/providers/enquiry-notifications-provider";
import type { EnquiryItem, ResolutionOutcome } from "@/providers/enquiry-notifications-provider";
import type { EnquiryOutcome } from "@/lib/enquiries";
import { NextStepLine, StageChip } from "@/components/enquiries/enquiry-actions";
import { EnquiryNameControl } from "@/components/enquiries/enquiry-name";
import { NUMBER_LABELS, NUMBER_LABEL_TEXT } from "@/lib/whatsapp-gate";

const OUTCOME_LABEL: Record<EnquiryOutcome, string> = {
  converted: "Converted to lead",
  not_interested: "Not interested / no fit",
  no_response: "Followed up — no response",
  superseded: "Superseded by a later enquiry",
  spam: "Spam",
};

const OUTCOME_BG: Record<EnquiryOutcome, string> = {
  converted: "bg-emerald-100 text-emerald-800",
  not_interested: "bg-slate-100 text-slate-700",
  no_response: "bg-amber-100 text-amber-800",
  superseded: "bg-slate-50 text-slate-500 border border-dashed border-slate-300",
  spam: "bg-red-50 text-red-700 border border-dashed border-red-200",
};

function timeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

// An unclaimed enquiry this old is long past "needs a reply in hours" — calling it
// "Overdue ≥4h" is misleading, so it reads Stale instead.
const STALE_AFTER_MS = 7 * 24 * 3600 * 1000;

function urgency(item: EnquiryItem): "red" | "yellow" | "stale" | "ok" {
  if (item.resolvedAt) return "ok";
  const now = Date.now();
  if (!item.claimedAt) {
    const ageMs = now - new Date(item.attentionResetAt).getTime();
    if (ageMs >= STALE_AFTER_MS) return "stale";
    if (ageMs >= 4 * 3600 * 1000) return "red";
    if (ageMs >= 2 * 3600 * 1000) return "yellow";
    return "ok";
  }
  const claimAgeMs = now - new Date(item.claimedAt).getTime();
  if (claimAgeMs >= 24 * 3600 * 1000) return "stale";
  return "ok";
}

interface Props {
  item: EnquiryItem;
  onNavigate?: () => void;
  compact?: boolean;
}

export function EnquiryQueueRow({ item, onNavigate, compact = false }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const panelOn = useLeadsHomeV2();
  const { claim, unclaim, resolve, markNotALead } = useEnquiryNotifications();

  const u = urgency(item);
  const isResolved = !!item.resolvedAt;

  const borderClass = isResolved
    ? "border-slate-200 bg-slate-50/60 opacity-70"
    : u === "red"
      ? "border-red-300 bg-red-50/40"
      : u === "yellow"
        ? "border-amber-300 bg-amber-50/40"
        : u === "stale"
          ? "border-orange-200 bg-orange-50/30"
          : "border-slate-200 bg-white";

  function goToLead() {
    onNavigate?.();
    router.push(panelOn ? `/leads/${item.leadId}/activity` : `/leads/${item.leadId}`);
  }

  return (
    <div
      className={`rounded-lg border ${borderClass} ${compact ? "px-2.5 py-2" : "px-3 py-2.5"} transition-colors`}
    >
      <div className="flex items-start justify-between gap-2">
        <button onClick={goToLead} className="min-w-0 flex-1 text-left">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-sm font-medium truncate">{item.name}</span>
            {item.isReEnquiry && !isResolved && (
              <span
                className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                title="Customer has re-submitted the form"
              >
                <RefreshCw className="h-2.5 w-2.5" />
                Re-enquiry
              </span>
            )}
            {!item.isReEnquiry && !isResolved && (
              <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                First enquiry
              </span>
            )}
            {!isResolved && (item.messageCount ?? 0) > 1 && (
              <span
                className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800"
                title="The customer has written more than once on this enquiry"
              >
                {item.messageCount} messages
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground truncate">
            {item.source}
            {!compact && item.mobile && <> · +91 {item.mobile}</>}
            {" · "}
            <span className="font-mono">{item.reference}</span>
          </p>
          {item.message && (
            <p className="mt-0.5 line-clamp-2 text-xs text-foreground/80" title={item.message}>
              “{item.message}”
              {(item.messageCount ?? 0) > 1 && (
                <span className="ml-1 text-[10px] text-muted-foreground">+{(item.messageCount ?? 1) - 1} earlier</span>
              )}
            </p>
          )}
        </button>

        <div className="shrink-0 flex flex-col items-end gap-0.5 text-right">
          {isResolved && item.resolutionOutcome && (
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${OUTCOME_BG[item.resolutionOutcome]}`}>
              {OUTCOME_LABEL[item.resolutionOutcome]}
            </span>
          )}
          {!isResolved && u === "red" && (
            <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
              Overdue ≥4h
            </span>
          )}
          {!isResolved && u === "yellow" && (
            <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
              Overdue ≥2h
            </span>
          )}
          {!isResolved && u === "stale" && (
            <span className="rounded-full bg-orange-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
              Stale
            </span>
          )}
          <span className="text-[10px] text-muted-foreground tabular-nums">
            {timeAgo(item.attentionResetAt)} ago
          </span>
        </div>
      </div>

      {!isResolved && item.namePlaceholder && (
        <div className="mt-1">
          <EnquiryNameControl
            enquiryId={item.enquiryId}
            name={item.name}
            placeholder
            suggestedName={item.suggestedName}
            onChanged={() => {}}
          />
        </div>
      )}

      {isResolved && (item.claimerName || item.resolverName) && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          {item.claimerName && <>Claimed by {item.claimerName}</>}
          {item.claimerName && item.resolverName && " · "}
          {item.resolverName && <>Resolved by {item.resolverName}</>}
        </p>
      )}

      {!isResolved && (item.nextStep || (item.stage && item.stage.key !== "new" && item.stage.key !== "contacted")) && (
        <div className="mt-1.5 space-y-1">
          {item.stage && item.stage.key !== "new" && item.stage.key !== "contacted" && <StageChip stage={item.stage} />}
          <NextStepLine nextStep={item.nextStep} followUpAt={item.followUpAt} />
        </div>
      )}

      {!isResolved && (
        <div className="mt-2 flex items-center gap-1.5 flex-wrap">
          {item.claimedAt ? (
            <button
              onClick={() => unclaim(item.enquiryId)}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-200 transition-colors"
              title="Release this claim"
            >
              <UserCheck className="h-3 w-3" />
              {item.claimerName ?? "Someone"} is on it
              <X className="h-2.5 w-2.5 opacity-60 ml-0.5" />
            </button>
          ) : (
            <button
              onClick={() => claim(item.enquiryId)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 transition-colors"
            >
              <UserCheck className="h-3 w-3" />
              I&apos;ll take this
            </button>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 transition-colors">
                <Check className="h-3 w-3" />
                Resolve
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuItem onClick={() => resolve(item.enquiryId, "converted")}>
                <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-2" />
                Converted to lead
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => resolve(item.enquiryId, "not_interested")}>
                <span className="inline-block w-2 h-2 rounded-full bg-slate-400 mr-2" />
                Not interested / no fit
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => resolve(item.enquiryId, "no_response")}>
                <span className="inline-block w-2 h-2 rounded-full bg-amber-500 mr-2" />
                Followed up — no response
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {item.sourceTag === "whatsapp" && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                  title="Staff, a vendor or anyone who is not a prospect: their messages stop opening enquiries"
                >
                  <Ban className="h-3 w-3" />
                  Not a lead
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  Labels this whole number. Its future messages stop opening enquiries; Undo is offered right after.
                </div>
                {NUMBER_LABELS.map((label) => (
                  <DropdownMenuItem key={label} onClick={() => markNotALead(item.enquiryId, label)}>
                    {NUMBER_LABEL_TEXT[label]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          <button
            onClick={() => {
              onNavigate?.();
              // With the new navigation the call form opens as a panel over the Leads list.
              router.push(panelOn ? checkPanelHref(item.enquiryId, pathname, window.location.search) : `/leads/contact-back/${item.enquiryId}`);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-primary/40 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/5 transition-colors"
          >
            <Phone className="h-3 w-3" />
            Start discovery
          </button>

          <button
            onClick={goToLead}
            className="ml-auto text-[11px] font-medium text-primary hover:underline"
          >
            Open →
          </button>
        </div>
      )}
    </div>
  );
}

import { RAZORPAY_NEW_LINK_NOTE } from "@/lib/send-preview";
import { MessageSquareWarning } from "lucide-react";

/**
 * Razorpay messages the customer itself (SMS + email, and its own reminders)
 * when a payment link is made with notifications on. Those messages can't be
 * previewed or logged here, so every send that may make a new link says so.
 * Owner decision 22 Dec 2026: keep Razorpay's messages, but always disclose them.
 */
export { RAZORPAY_NEW_LINK_NOTE };

export function RazorpayNote({ className = "" }: { className?: string }) {
  return (
    <p className={`flex items-start gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-2 text-xs text-sky-900 ${className}`}>
      <MessageSquareWarning className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{RAZORPAY_NEW_LINK_NOTE}</span>
    </p>
  );
}

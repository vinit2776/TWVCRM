"use client";

import { useState } from "react";
import { AlertTriangle, Loader2, Mail, MessageCircle, Paperclip } from "lucide-react";
import { RazorpayNote } from "@/components/click-confidence/razorpay-note";
import type { SendPreview } from "@/lib/send-preview";

/**
 * What the customer will get, channel by channel, shown before Send. The
 * content comes from the send route's own preview mode, so it is the message
 * that goes out, not a summary of it.
 */
export function SendPreviewPanel({ preview, loading, error }: {
  preview: SendPreview | null;
  loading: boolean;
  error: string | null;
}) {
  const [tab, setTab] = useState<"email" | "whatsapp">("email");
  const active = tab === "whatsapp" && preview?.whatsapp ? "whatsapp" : "email";

  if (error) {
    return (
      <p className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>The preview couldn&apos;t load ({error}). Sending still works; check the details above before you send.</span>
      </p>
    );
  }
  if (!preview) {
    return (
      <div className="flex items-center gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading what the customer will receive…
      </div>
    );
  }

  if (preview.blocked) {
    return (
      <p className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>{preview.blocked}</span>
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1 text-xs">
        <span className="mr-1 font-medium uppercase tracking-wide text-muted-foreground">What the customer gets</span>
        {preview.email && (
          <button
            type="button"
            onClick={() => setTab("email")}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${active === "email" ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground"}`}
          >
            <Mail className="h-3 w-3" /> Email
          </button>
        )}
        {preview.whatsapp && (
          <button
            type="button"
            onClick={() => setTab("whatsapp")}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${active === "whatsapp" ? "border-green-600 bg-green-50 text-green-700" : "text-muted-foreground"}`}
          >
            <MessageCircle className="h-3 w-3" /> WhatsApp
          </button>
        )}
        {loading && <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      </div>

      {active === "email" && preview.email && (
        <div className="space-y-1.5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
            <dt className="text-muted-foreground">To</dt><dd className="break-all">{preview.email.to}</dd>
            {preview.email.cc.length > 0 && (<><dt className="text-muted-foreground">CC</dt><dd className="break-all">{preview.email.cc.join(", ")}</dd></>)}
            <dt className="text-muted-foreground">Subject</dt><dd className="font-medium">{preview.email.subject}</dd>
          </dl>
          <iframe
            title="Email preview"
            // Links are off: some are tracked, and a click here would count as the customer opening the invoice.
            srcDoc={`<style>a{pointer-events:none}</style>${preview.email.html}`}
            sandbox=""
            className="h-72 w-full rounded border bg-white"
          />
          {preview.email.attachments.length > 0 && (
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <Paperclip className="h-3 w-3" /> {preview.email.attachments.join(", ")}
            </p>
          )}
        </div>
      )}

      {active === "whatsapp" && preview.whatsapp && (
        <div className="space-y-1.5 rounded-md bg-[#efeae2] p-3">
          <p className="text-xs text-slate-600">To {preview.whatsapp.to}</p>
          {preview.whatsapp.text ? (
            <div className="max-w-[85%] rounded-lg rounded-tl-none bg-white px-3 py-2 text-sm shadow-sm">
              {preview.whatsapp.document && (
                <p className="mb-1.5 flex items-center gap-1 rounded bg-slate-100 px-2 py-1 text-xs text-slate-700">
                  <Paperclip className="h-3 w-3" /> {preview.whatsapp.document}
                </p>
              )}
              <p className="whitespace-pre-wrap">{preview.whatsapp.text}</p>
            </div>
          ) : (
            <p className="text-xs text-amber-800">{preview.whatsapp.problem ?? "The WhatsApp wording couldn't be shown."}</p>
          )}
          {preview.whatsapp.text && !preview.whatsapp.approved && (
            <p className="text-xs text-amber-800">MSG91 doesn&apos;t show this template as approved, so the WhatsApp may not deliver.</p>
          )}
        </div>
      )}

      {preview.razorpay && <RazorpayNote />}
    </div>
  );
}

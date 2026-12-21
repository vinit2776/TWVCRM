"use client";

import { useEffect, useState } from "react";
import { XCircle } from "lucide-react";
import { formatDate } from "@/lib/utils";

interface OwnRequest {
  status: string;
  rejection_reason: string | null;
  acted_at: string | null;
}

/**
 * For someone who asks for ad hoc vouchers (not an approver): if their latest request
 * here was rejected, say so with the reason. Raising a new request replaces it.
 */
export function LastVoucherRequestNotice({ endpoint, locationId, refreshKey }: {
  endpoint: "/api/unifi/requests" | "/api/ruijie/requests";
  locationId: string;
  refreshKey?: number;
}) {
  const [latest, setLatest] = useState<OwnRequest | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${endpoint}?location_id=${locationId}&status=all&mine=1`)
      .then((res) => (res.ok ? res.json() : { data: [] }))
      .then((json: { data?: OwnRequest[] }) => { if (!cancelled) setLatest(json.data?.[0] ?? null); })
      .catch(() => { if (!cancelled) setLatest(null); });
    return () => { cancelled = true; };
  }, [endpoint, locationId, refreshKey]);

  if (latest?.status !== "rejected") return null;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
      <XCircle className="h-4 w-4 mt-0.5 shrink-0" />
      <p>
        Your last voucher request was rejected{latest.acted_at ? ` on ${formatDate(latest.acted_at)}` : ""}
        {latest.rejection_reason ? <>: &ldquo;{latest.rejection_reason}&rdquo;</> : "."} You can raise it again.
      </p>
    </div>
  );
}

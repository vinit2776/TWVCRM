"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { ChevronDown, ChevronRight, History } from "lucide-react";

interface EventRow {
  id: string; kind: string; detail: string | null; created_at: string;
  performer: { full_name: string } | { full_name: string }[] | null;
}

const KIND_LABEL: Record<string, string> = {
  sent_to_door: "Sent to the door",
  fingerprint_started: "Fingerprint enrollment started",
  fingerprint_enrolled: "Fingerprint enrolled",
  card_issued: "Card issued",
  re_sent: "Sent to the door again",
  exit_fingerprint_enrolled: "Exit unit fingerprint confirmed",
};

/** What was enrolled for this person, when, and by whom. Loads when opened. */
export function EnrollmentHistory({ accessUserIds }: { accessUserIds: string[] }) {
  const supabase = useMemo(() => createClient(), []);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<EventRow[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const key = accessUserIds.join(",");

  useEffect(() => {
    if (!open || accessUserIds.length === 0) return;
    let live = true;
    (async () => {
      const { data, error } = await supabase
        .from("cosec_enrollment_events")
        .select("id, kind, detail, created_at, performer:users(full_name)")
        .in("access_user_id", accessUserIds)
        .order("created_at", { ascending: false });
      if (!live) return;
      // The table may not exist yet while its migration is pending: say so instead of failing.
      if (error) { setUnavailable(true); return; }
      setRows((data ?? []) as unknown as EventRow[]);
    })();
    return () => { live = false; };
    // key stands in for the array contents
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key, supabase]);

  if (accessUserIds.length === 0) return null;
  const who = (r: EventRow) => {
    const p = Array.isArray(r.performer) ? r.performer[0] : r.performer;
    return p?.full_name ? `by ${p.full_name}` : "by the system";
  };

  return (
    <div className="mt-2">
      <button type="button" onClick={() => setOpen(o => !o)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<History size={12} />History
      </button>
      {open && (
        <div className="mt-1.5 space-y-1 border-l pl-3 text-xs">
          {unavailable && <div className="text-muted-foreground">History is not available yet.</div>}
          {!unavailable && rows === null && <div className="text-muted-foreground">Loading…</div>}
          {rows?.length === 0 && <div className="text-muted-foreground">Nothing recorded yet. Events from now on are kept here.</div>}
          {rows?.map(r => (
            <div key={r.id}>
              <span className="font-medium">{KIND_LABEL[r.kind] ?? r.kind}</span>
              {r.detail && <span className="text-muted-foreground"> · {r.detail}</span>}
              <div className="text-muted-foreground">
                {new Date(r.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} · {who(r)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

"use client";

import { useEffect, useMemo, useState } from "react";
import { DoorOpen, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DOOR_OPEN_REASONS, reasonProblem } from "@/lib/door-open";

type OpenableDoor = { id: string; label: string; location_id: string | null; location_name: string; online: boolean };

/**
 * Open a door from the CRM. The person picks a door they are allowed to open and says why;
 * the server records the open (or the failure) with their name and the reason.
 * `presetDeviceId` selects a door up front, used from a door's own page.
 */
export function OpenDoorDialog({
  open,
  onOpenChange,
  presetDeviceId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  presetDeviceId?: string;
}) {
  const [doors, setDoors] = useState<OpenableDoor[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDeviceId(presetDeviceId ?? null);
    setReason(null);
    setNote("");
    setLoadError(null);
    setDoors(null);
    fetch("/api/cosec/openable-doors")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) setLoadError(d.error);
        else setDoors(d.doors ?? []);
      })
      .catch(() => setLoadError("Could not load the doors. Try again."));
  }, [open, presetDeviceId]);

  const byLocation = useMemo(() => {
    const map = new Map<string, OpenableDoor[]>();
    for (const d of doors ?? []) map.set(d.location_name, [...(map.get(d.location_name) ?? []), d]);
    return [...map.entries()];
  }, [doors]);

  const problem = reasonProblem(reason, note);
  const canSubmit = !!deviceId && !problem && !busy;

  async function submit() {
    if (!canSubmit || !deviceId || !reason) return;
    setBusy(true);
    try {
      const res = await fetch("/api/cosec/open-door", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: deviceId, reason_code: reason, note: note.trim() || undefined }),
      });
      const result = await res.json();
      const label = doors?.find((d) => d.id === deviceId)?.label ?? "Door";
      if (result.ok) {
        toast.success(`${label} opened. Logged with your reason.`);
        if (result.logged === false) toast.warning("The door opened but the record could not be saved. Tell IT.");
        onOpenChange(false);
      } else {
        toast.error(result.error || "The door did not open");
      }
    } catch {
      toast.error("The door did not open");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Open a door</DialogTitle>
          <DialogDescription>Choose the door and say why. It is recorded with your name, the time and your reason.</DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          <div>
            <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">1. Door</div>
            {loadError && <p className="text-sm text-red-600">{loadError}</p>}
            {!doors && !loadError && <p className="text-sm text-muted-foreground">Loading doors…</p>}
            {doors && doors.length === 0 && (
              <p className="text-sm text-muted-foreground">You have no doors to open. Ask an admin to give you a location.</p>
            )}
            {byLocation.map(([loc, list]) => (
              <div key={loc} className="mb-2">
                <div className="mb-1 text-xs text-muted-foreground">{loc}</div>
                {list.map((d) => {
                  const selected = deviceId === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      disabled={!d.online}
                      onClick={() => setDeviceId(d.id)}
                      className={`mb-1.5 flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                        selected ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                      } ${!d.online ? "cursor-not-allowed bg-muted/40 text-muted-foreground" : ""}`}
                    >
                      <span className="flex items-center gap-2">
                        <span className={`inline-block h-2 w-2 rounded-full ${d.online ? "bg-green-500" : "bg-red-500"}`} />
                        {d.label}
                      </span>
                      {!d.online && <span className="text-xs">offline, cannot be opened</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div>
            <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              2. Why are you opening it? <span className="text-red-600">required</span>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {DOOR_OPEN_REASONS.map((r) => (
                <button
                  key={r.code}
                  type="button"
                  onClick={() => setReason(r.code)}
                  className={`rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                    reason === r.code ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                  } ${r.code === "other" ? "sm:col-span-2" : ""}`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <Textarea
              className="mt-2"
              rows={2}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Name and detail, e.g. Mr. Rao from Acko, here for the 11 am meeting"
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <DoorOpen className="mr-1.5 h-4 w-4" />}
            Open the door
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

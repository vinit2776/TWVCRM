"use client";

import { useEffect, useMemo, useState } from "react";
import { Briefcase, Check, ChevronLeft, ChevronRight, DoorOpen, Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DOOR_OPEN_REASONS, reasonProblem } from "@/lib/door-open";

type OpenableDoor = { id: string; label: string; category: "entry_point" | "business_centre"; location_id: string | null; location_name: string; online: boolean };
type Step = "door" | "reason" | "details" | "confirm" | "result";

const REASON_ICON: Record<string, string> = {
  visitor: "👤",
  member_forgot: "💳",
  staff_locked_out: "🔑",
  delivery: "📦",
  housekeeping: "🧹",
  emergency: "🚨",
  other: "✏️",
};

/**
 * Open a door from the CRM, one question per screen so it works with a thumb on a phone:
 * door, reason, details (only for "Other"), then a check screen with one big button.
 * The server records the open (or the failure) with the person's name and the reason.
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
  const [step, setStep] = useState<Step>("door");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setDeviceId(presetDeviceId ?? null);
    setReason(null);
    setNote("");
    setStep("door");
    setOutcome(null);
    setLoadError(null);
    setDoors(null);
    fetch("/api/cosec/openable-doors")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) {
          setLoadError(d.error);
          return;
        }
        const list: OpenableDoor[] = d.doors ?? [];
        setDoors(list);
        // Skip the door screen when the choice is already made: a door's own page, or only one door to open.
        const onlineDoors = list.filter((x) => x.online);
        if (presetDeviceId && list.some((x) => x.id === presetDeviceId)) setStep("reason");
        else if (!presetDeviceId && list.length === 1 && onlineDoors.length === 1) {
          setDeviceId(onlineDoors[0].id);
          setStep("reason");
        }
      })
      .catch(() => setLoadError("Could not load the doors. Try again."));
  }, [open, presetDeviceId]);

  const byLocation = useMemo(() => {
    const map = new Map<string, OpenableDoor[]>();
    for (const d of doors ?? []) map.set(d.location_name, [...(map.get(d.location_name) ?? []), d]);
    return [...map.entries()];
  }, [doors]);

  const door = doors?.find((d) => d.id === deviceId) ?? null;
  const reasonLabel = DOOR_OPEN_REASONS.find((r) => r.code === reason)?.label ?? "";
  const problem = reasonProblem(reason, note);
  // The door screen is the first screen unless it was skipped.
  const doorChosenUpFront = !!presetDeviceId || (doors?.length === 1);
  const steps: Step[] = doorChosenUpFront ? ["reason", "details", "confirm"] : ["door", "reason", "details", "confirm"];

  function back() {
    if (step === "confirm") setStep(reason === "other" ? "details" : "reason");
    else if (step === "details") setStep("reason");
    else if (step === "reason" && !doorChosenUpFront) setStep("door");
  }

  function chooseReason(code: string) {
    setReason(code);
    if (code === "other") setStep("details");
    else setStep("confirm");
  }

  async function submit() {
    if (!deviceId || !reason || problem || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/cosec/open-door", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: deviceId, reason_code: reason, note: note.trim() || undefined }),
      });
      const result = await res.json();
      if (result.ok) {
        setOutcome({
          ok: true,
          message: result.logged === false
            ? "The door opened but the record could not be saved. Tell IT."
            : `Logged with your reason: ${reasonLabel}.`,
        });
      } else {
        setOutcome({ ok: false, message: result.error || "The door did not open. This attempt is still logged." });
      }
    } catch {
      setOutcome({ ok: false, message: "The door did not open. Check your connection and try again." });
    } finally {
      setBusy(false);
      setStep("result");
    }
  }

  const canGoBack = !busy && (step === "confirm" || step === "details" || (step === "reason" && !doorChosenUpFront));
  const currentIndex = steps.indexOf(step);

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent
        className="flex max-h-dvh flex-col gap-0 overflow-hidden p-0 max-sm:!top-0 max-sm:!left-0 max-sm:h-dvh max-sm:!w-screen max-sm:!max-w-none max-sm:!translate-x-0 max-sm:!translate-y-0 max-sm:rounded-none sm:h-[640px] sm:max-w-md"
      >
        <DialogTitle className="sr-only">Open a door</DialogTitle>
        <DialogDescription className="sr-only">Choose the door and say why. It is recorded with your name, the time and your reason.</DialogDescription>

        <div className="flex items-center gap-2 bg-primary px-4 py-3 pr-12 text-primary-foreground">
          {canGoBack && (
            <button type="button" onClick={back} aria-label="Back" className="-ml-1 rounded p-1 hover:bg-white/10">
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          <span className="font-semibold">{step === "result" ? (outcome?.ok ? "Done" : "Not opened") : step === "confirm" ? "Check and open" : "Open a door"}</span>
        </div>

        {step !== "result" && currentIndex >= 0 && (
          <div className="flex gap-1.5 px-4 pt-3">
            {steps.map((s, i) => (
              <div key={s} className={`h-1.5 flex-1 rounded-full ${i <= currentIndex ? "bg-primary" : "bg-muted"}`} />
            ))}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-4 py-4">
          {step === "door" && (
            <>
              <h2 className="text-xl font-semibold">Which door?</h2>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">Tap the door to open.</p>
              {loadError && <p className="text-sm text-red-600">{loadError}</p>}
              {!doors && !loadError && <p className="text-sm text-muted-foreground">Loading doors…</p>}
              {doors && doors.length === 0 && (
                <p className="text-sm text-muted-foreground">You have no doors to open. Ask an admin to give you a location.</p>
              )}
              {byLocation.map(([loc, list]) => (
                <div key={loc} className="mb-4">
                  <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{loc}</div>
                  {(["entry_point", "business_centre"] as const).map((cat) => {
                    const group = list.filter((d) => d.category === cat);
                    if (group.length === 0) return null;
                    const isBc = cat === "business_centre";
                    return (
                      <div key={cat} className="mb-2">
                        <div className={`mb-1.5 flex items-center gap-1.5 text-xs font-semibold ${isBc ? "text-indigo-700" : "text-teal-800"}`}>
                          {isBc ? <Briefcase className="h-3.5 w-3.5" /> : <DoorOpen className="h-3.5 w-3.5" />}
                          {isBc ? "Business centre doors" : "Entry doors"}
                        </div>
                        {group.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            disabled={!d.online}
                            onClick={() => {
                              setDeviceId(d.id);
                              setStep("reason");
                            }}
                            className={`mb-2 flex min-h-14 w-full items-center gap-3 rounded-2xl border-2 border-l-8 px-4 py-3 text-left text-base transition-colors ${
                              d.online
                                ? isBc
                                  ? "border-indigo-200 border-l-indigo-500 bg-indigo-50/50 active:bg-indigo-100"
                                  : "border-teal-200 border-l-teal-600 bg-teal-50/40 active:bg-teal-100"
                                : "cursor-not-allowed border-dashed bg-muted/40 text-muted-foreground"
                            }`}
                          >
                            <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${d.online ? "bg-green-500" : "bg-red-500"}`} />
                            <span className="flex-1">
                              {d.label}
                              {!d.online && <span className="block text-xs">Offline, cannot be opened</span>}
                            </span>
                            {d.online && <ChevronRight className="h-5 w-5 text-muted-foreground" />}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              ))}
            </>
          )}

          {step === "reason" && (
            <>
              <h2 className="text-xl font-semibold">Why are you opening it?</h2>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">
                {door?.label ? `${door.label} (${door.category === "business_centre" ? "business centre" : "entry"}) · ` : ""}This is recorded with your name.
              </p>
              {DOOR_OPEN_REASONS.map((r) => (
                <button
                  key={r.code}
                  type="button"
                  onClick={() => chooseReason(r.code)}
                  className={`mb-2 flex min-h-14 w-full items-center gap-3 rounded-2xl border-2 px-4 py-3 text-left text-base transition-colors active:border-primary active:bg-primary/5 ${
                    r.code === "emergency" ? "border-red-200 bg-red-50/60" : ""
                  }`}
                >
                  <span className="w-7 shrink-0 text-center text-xl">{REASON_ICON[r.code]}</span>
                  <span className="flex-1">{r.label}</span>
                  <ChevronRight className="h-5 w-5 text-muted-foreground" />
                </button>
              ))}
            </>
          )}

          {step === "details" && (
            <>
              <h2 className="text-xl font-semibold">Tell us more</h2>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">Who is it and what for? Required for &ldquo;Other&rdquo;.</p>
              <Textarea
                autoFocus
                rows={5}
                maxLength={300}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Name and detail, e.g. Mr. Rao from Acko, here for the 11 am meeting"
                className="text-base"
              />
            </>
          )}

          {step === "confirm" && (
            <>
              <h2 className="text-xl font-semibold">Ready to open?</h2>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">Check it, then tap the button.</p>
              <div className="mb-3 divide-y rounded-2xl border-2">
                <div className="flex justify-between gap-3 px-4 py-3 text-sm"><span className="text-muted-foreground">Door</span><b className="text-right">{door?.label}</b></div>
                <div className="flex justify-between gap-3 px-4 py-3 text-sm"><span className="text-muted-foreground">Reason</span><b className="text-right">{reasonLabel}</b></div>
                <div className="flex justify-between gap-3 px-4 py-3 text-sm">
                  <span className="text-muted-foreground">Note</span>
                  {note.trim() ? (
                    <b className="text-right">{note.trim()}</b>
                  ) : (
                    <button type="button" className="text-primary underline" onClick={() => setStep("details")}>Add a note</button>
                  )}
                </div>
              </div>
              <div className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">The door unlocks for a few seconds. This is logged with your name.</div>
            </>
          )}

          {step === "result" && outcome && (
            <div className="pt-12 text-center">
              <div className={`mx-auto mb-5 flex h-24 w-24 items-center justify-center rounded-full ${outcome.ok ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                {outcome.ok ? <Check className="h-12 w-12" /> : <TriangleAlert className="h-12 w-12" />}
              </div>
              <h2 className="text-xl font-semibold">{outcome.ok ? `${door?.label ?? "Door"} opened` : "The door did not open"}</h2>
              <p className="mx-6 mt-2 text-sm text-muted-foreground">{outcome.message}</p>
            </div>
          )}
        </div>

        {step === "details" && (
          <div className="border-t px-4 pb-4 pt-3">
            <Button className="h-14 w-full rounded-2xl text-base" disabled={!!problem} onClick={() => setStep("confirm")}>Continue</Button>
          </div>
        )}
        {step === "confirm" && (
          <div className="border-t px-4 pb-4 pt-3">
            <Button className="h-14 w-full rounded-2xl text-base font-semibold" disabled={!!problem || busy} onClick={submit}>
              {busy ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <DoorOpen className="mr-2 h-5 w-5" />}
              Open the door
            </Button>
            <Button variant="ghost" className="mt-1 h-11 w-full text-muted-foreground" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        )}
        {step === "result" && outcome && (
          <div className="border-t px-4 pb-4 pt-3">
            {outcome.ok ? (
              <Button className="h-14 w-full rounded-2xl text-base" onClick={() => onOpenChange(false)}>Done</Button>
            ) : (
              <>
                <Button className="h-14 w-full rounded-2xl text-base" onClick={() => { setOutcome(null); setStep("confirm"); }}>Try again</Button>
                <Button variant="ghost" className="mt-1 h-11 w-full text-muted-foreground" onClick={() => onOpenChange(false)}>Close</Button>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

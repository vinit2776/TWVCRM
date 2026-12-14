"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CheckCircle2, CreditCard, Loader2 } from "lucide-react";
import { toast } from "sonner";

const POLL_MS = 3000;

interface Props {
  enrollmentId: string;
  personName: string;
  devices: { device_id: string; label: string }[];
  onDone: () => void;
}

/**
 * Card step: head office opens a 60 second window on one door while the person stands there with
 * their card. The page asks for status every few seconds; the card is saved on the person and set
 * on every door that uses cards. Nothing is held open on the server.
 */
export function StaffCardPanel({ enrollmentId, personName, devices, onDone }: Props) {
  const [deviceId, setDeviceId] = useState(devices[0]?.device_id ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ last4: string; set: number; failed: string[] } | null>(null);
  const timers = useRef<{ tick?: ReturnType<typeof setInterval>; poll?: ReturnType<typeof setInterval> }>({});

  const stop = useCallback(() => {
    clearInterval(timers.current.tick);
    clearInterval(timers.current.poll);
    timers.current = {};
  }, []);
  useEffect(() => stop, [stop]);

  const check = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff-enrollments/${enrollmentId}/card-read/status`);
      const json = await res.json();
      if (json.state === "saved") {
        stop();
        setRemaining(0);
        setSaved({ last4: json.cardLast4, set: json.devicesSet, failed: json.devicesFailed ?? [] });
        toast.success(`${personName}'s card is saved`);
        onDone();
      } else if (json.state === "expired") {
        stop();
        setRemaining(0);
        setError("No card was tapped in time. Press start and try again.");
      } else if (json.state === "error") {
        stop();
        setRemaining(0);
        setError(json.error ?? "The card could not be saved");
      } else if (json.state === "waiting") {
        setNote(json.deviceError ? `Cannot read the device right now: ${json.deviceError}` : null);
      }
    } catch {
      setNote("Cannot check the device right now.");
    }
  }, [enrollmentId, personName, onDone, stop]);

  async function start() {
    setStarting(true);
    setError(null);
    setNote(null);
    setSaved(null);
    try {
      const res = await fetch(`/api/staff-enrollments/${enrollmentId}/card-read/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: deviceId, confirm_present: true }),
      });
      const json = await res.json();
      if (!res.ok) { setError(json.error ?? "Could not start the card read"); return; }
      stop();
      setRemaining(json.windowSeconds);
      timers.current.tick = setInterval(() => setRemaining(r => (r > 0 ? r - 1 : 0)), 1000);
      timers.current.poll = setInterval(check, POLL_MS);
    } catch {
      setError("Could not start the card read");
    } finally {
      setStarting(false);
    }
  }

  const running = remaining > 0;
  // Window over without a result: stop polling.
  useEffect(() => {
    if (!running && timers.current.tick) stop();
  }, [running, stop]);

  return (
    <div className="space-y-2">
      <div className="text-sm font-medium flex items-center gap-1.5"><CreditCard className="h-4 w-4" /> Card</div>
      {saved ? (
        <div className="text-sm space-y-1">
          <div className="flex items-center gap-1.5 text-green-700"><CheckCircle2 className="h-4 w-4" /> Card ending {saved.last4} saved and set on {saved.set} device(s)</div>
          {saved.failed.length > 0 && <div className="text-xs text-amber-700">Not reached: {saved.failed.join(", ")}. It will be retried.</div>}
        </div>
      ) : running ? (
        <div className="space-y-1">
          <div className="text-3xl font-semibold tabular-nums">{remaining} s</div>
          <div className="text-sm text-muted-foreground">{personName}: tap your card on the reader now. This updates by itself.</div>
        </div>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Optional. Ask {personName} to stand at the door with their card, then start. They have 60 seconds. Whoever taps a card in that time gets it saved as {personName}.
          </p>
          {devices.length > 1 && (
            <select className="text-sm border rounded-md px-2 py-1" value={deviceId} onChange={e => setDeviceId(e.target.value)}>
              {devices.map(d => <option key={d.device_id} value={d.device_id}>{d.label}</option>)}
            </select>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            <span>I have checked that {personName} is the person at the reader</span>
          </label>
          <Button size="sm" onClick={start} disabled={!confirmed || starting || !deviceId}>
            {starting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />} Start card read
          </Button>
        </>
      )}
      {error && <div className="text-sm text-red-700">{error}</div>}
      {note && <div className="text-xs text-amber-700">{note}</div>}
    </div>
  );
}

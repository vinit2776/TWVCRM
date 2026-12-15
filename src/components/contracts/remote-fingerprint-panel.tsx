"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Fingerprint, Loader2, CheckCircle2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";

const WINDOW_SECONDS = 60;
// Short, so the person at the reader is told to lift their thumb soon after the print is captured.
const POLL_MS = 2000;
// Keep the green "captured" message up this long before the panel hands back to its parent.
const DONE_HOLD_MS = 3500;

/**
 * Fingerprint step for a door with no keypad or display: nothing can be typed to begin an
 * enrollment, so head office starts it while the person stands at the reader, and watches
 * for the device to confirm. Used by both the access wizard and the contract Access section.
 */
export function RemoteFingerprintPanel({
  accessUserId,
  personName,
  deviceLabel,
  onDone,
}: {
  accessUserId: string;
  personName: string;
  deviceLabel: string;
  onDone: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [deviceNote, setDeviceNote] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const checking = useRef(false);
  const timers = useRef<{ tick?: ReturnType<typeof setInterval>; poll?: ReturnType<typeof setInterval> }>({});

  const stop = useCallback(() => {
    clearInterval(timers.current.tick);
    clearInterval(timers.current.poll);
    timers.current = {};
  }, []);

  useEffect(() => stop, [stop]);

  const check = useCallback(async () => {
    // A slow door answer must not stack up requests behind it.
    if (checking.current) return;
    checking.current = true;
    try {
      const res = await fetch(`/api/cosec/fingerprint-enrollment-status?access_user_id=${accessUserId}`);
      const json = await res.json();
      if (json.enrolled) {
        stop();
        setRemaining(0);
        setDone(true);
        toast.success(`${personName}'s fingerprint is captured. They can lift their thumb`, { duration: 8000 });
        setTimeout(onDone, DONE_HOLD_MS);
        return;
      }
      setDeviceNote(
        json.deviceError
          ? `Cannot read the device right now: ${json.deviceError}`
          : json.liveCheckAvailable === false
          ? "The device does not report fingerprints live. Confirmation can take up to 5 minutes."
          : null
      );
    } catch {
      setDeviceNote("Cannot check the device right now.");
    } finally {
      checking.current = false;
    }
  }, [accessUserId, personName, onDone, stop]);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch("/api/cosec/start-fingerprint-enrollment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_user_id: accessUserId, confirm_present: true }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not start the enrollment");
        return;
      }
      stop();
      setRemaining(WINDOW_SECONDS);
      timers.current.tick = setInterval(() => {
        setRemaining((r) => {
          if (r <= 1) {
            stop();
            return 0;
          }
          return r - 1;
        });
      }, 1000);
      timers.current.poll = setInterval(check, POLL_MS);
    } finally {
      setStarting(false);
    }
  }

  const running = remaining > 0;

  if (done) {
    return (
      <div className="mt-4 rounded-lg border border-green-300 bg-green-50 p-5 text-green-900">
        <p className="flex items-center gap-2 text-xl font-bold"><CheckCircle2 size={22} /> Captured. You can lift your thumb now.</p>
        <p className="text-sm mt-1">{personName}&apos;s fingerprint is enrolled on {deviceLabel}.</p>
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-lg border border-blue-100 bg-blue-50/60 p-4 space-y-3">
      <div className="flex items-start gap-2.5">
        <Fingerprint size={18} className="text-blue-600 mt-0.5 shrink-0" />
        <div>
          <p className="text-sm font-semibold text-blue-900">Step 2 — Fingerprint Enrollment</p>
          <p className="text-sm text-blue-700 mt-1 leading-relaxed">
            <strong>{deviceLabel}</strong> has no keypad or display, so nothing is sent to {personName} to type. Have{" "}
            <strong>{personName}</strong> stand at the reader, then start the enrollment from here. They place their finger
            when the reader signals. This page updates when the device confirms.
          </p>
        </div>
      </div>

      {!running && (
        <label className="flex items-start gap-2 text-sm text-blue-900 cursor-pointer">
          <input
            type="checkbox"
            className="mt-1"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>
            {personName} is standing at the {deviceLabel} reader now. I have checked it is them: whoever places a finger
            is enrolled as them.
          </span>
        </label>
      )}

      {running ? (
        <div className="space-y-1">
          <p className="text-2xl font-bold text-blue-900 tabular-nums">{remaining} s</p>
          <p className="text-sm text-blue-700">
            {personName}: place your thumb on the reader and <strong>keep it there</strong>. Do not lift until this screen turns
            green and says it is captured. If the reader asks for the same finger again, put the same thumb back.
          </p>
          <Button size="sm" variant="outline" className="h-8 text-xs mt-1" onClick={stop}>
            Stop waiting
          </Button>
        </div>
      ) : (
        <Button size="sm" className="h-8 text-xs gap-1.5" disabled={!confirmed || starting} onClick={start}>
          {starting ? <Loader2 size={12} className="animate-spin" /> : <Fingerprint size={12} />}
          Start fingerprint enrollment on {deviceLabel}
        </Button>
      )}

      {error && (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1.5 flex items-start gap-1.5">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}
      {deviceNote && <p className="text-xs text-amber-700">{deviceNote}</p>}
    </div>
  );
}

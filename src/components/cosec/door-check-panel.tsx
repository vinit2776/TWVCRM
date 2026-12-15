"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { CheckCircle2, Loader2, ShieldAlert } from "lucide-react";

interface Missing { access_user_id: string; name: string; user_type: string }

/**
 * Compares who the CRM expects on this door with who the door actually holds, and re-sends anyone
 * missing (after a reset or a replaced controller). Fingerprints recorded on a wiped door are gone
 * and must be enrolled again at the reader.
 */
export function DoorCheckPanel({ deviceId }: { deviceId: string }) {
  const [busy, setBusy] = useState<"check" | "repair" | null>(null);
  const [result, setResult] = useState<{ expected: number; missing: Missing[] } | null>(null);

  async function check() {
    setBusy("check");
    try {
      const res = await fetch(`/api/cosec/device-check?device_id=${deviceId}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "The door did not answer");
      setResult(json);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The door did not answer");
    } finally { setBusy(null); }
  }

  async function repair() {
    setBusy("repair");
    try {
      const res = await fetch("/api/cosec/device-check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_id: deviceId }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not re-send");
      const failed = (json.failed ?? []) as { name: string; error: string }[];
      if (failed.length) toast.error(`Re-sent ${json.repaired}. ${failed.map(f => `${f.name}: ${f.error}`).join("; ")}`);
      else toast.success(`Re-sent ${json.repaired} ${json.repaired === 1 ? "person" : "people"} to the door.`);
      setBusy(null);
      await check();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not re-send");
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardContent className="p-4 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <div className="text-sm font-medium">Check this door</div>
            <div className="text-xs text-muted-foreground">Compares who the CRM expects here with who the door actually holds.</div>
          </div>
          <Button size="sm" variant="outline" onClick={check} disabled={busy !== null}>
            {busy === "check" && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Check now
          </Button>
        </div>
        {result && result.missing.length === 0 && (
          <div className="text-sm text-green-700 flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4" /> All {result.expected} people the CRM expects are on the door.</div>
        )}
        {result && result.missing.length > 0 && (
          <div className="space-y-2">
            <div className="text-sm text-amber-800 flex items-center gap-1.5"><ShieldAlert className="h-4 w-4" /> {result.missing.length} of {result.expected} are not on the door:</div>
            <ul className="text-sm list-disc pl-6">
              {result.missing.map(m => <li key={m.access_user_id}>{m.name} <span className="text-xs text-muted-foreground">({m.user_type === "member" ? "contract member" : "staff"})</span></li>)}
            </ul>
            <div className="text-xs text-muted-foreground">Re-sending puts them back on the door. A fingerprint that was on a wiped door is lost, so they enroll it again at the reader.</div>
            <Button size="sm" onClick={repair} disabled={busy !== null}>
              {busy === "repair" && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Re-send missing people
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

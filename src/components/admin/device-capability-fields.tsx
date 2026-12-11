"use client";

import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  READER_PRESETS,
  matchPreset,
  readerLabel,
  hasNoCredentials,
  type ReaderPreset,
} from "@/lib/device-capabilities";

export interface CapabilityValue {
  supports_biometric: boolean;
  supports_card: boolean;
  supports_pin: boolean;
}

const PRESET_CARDS: { key: ReaderPreset; title: string; hint: string; tone: string }[] = [
  { key: "biometric_nfc", title: "Biometric + NFC", hint: "Fingerprint scanner and keypad. The usual door.", tone: "green" },
  { key: "nfc_only", title: "NFC card only", hint: "No fingerprint scanner. Card, or PIN on the keypad.", tone: "slate" },
  { key: "biometric_only", title: "Biometric only", hint: "No display or keypad. Fingerprint only; no PIN is ever issued.", tone: "blue" },
];

const TONE: Record<string, string> = {
  green: "border-green-500 bg-green-50 ring-1 ring-green-400",
  slate: "border-slate-500 bg-slate-50 ring-1 ring-slate-400",
  blue: "border-blue-500 bg-blue-50 ring-1 ring-blue-400",
};

/**
 * Reader capability for a door device: quick presets plus the three switches
 * they set. Used by the add/edit dialog and the device page.
 */
export function DeviceCapabilityFields({
  value,
  onChange,
}: {
  value: CapabilityValue;
  onChange: (next: CapabilityValue) => void;
}) {
  const active = matchPreset(value);

  const rows: { key: keyof CapabilityValue; title: string; hint: string }[] = [
    { key: "supports_biometric", title: "Fingerprint reader", hint: "Hardware. The door has a fingerprint scanner." },
    { key: "supports_card", title: "Cards used", hint: "Policy. Turn on when you start issuing cards here. The reader may read cards even when this is off." },
    { key: "supports_pin", title: "Keypad (PIN)", hint: "Hardware. Leave off for a door with no display or keypad: no PIN is generated, pushed or emailed." },
  ];

  return (
    <div className="space-y-3">
      <Label>Reader Capability</Label>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {PRESET_CARDS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => onChange({ ...READER_PRESETS[p.key] })}
            className={`rounded-lg border p-3 text-left transition-colors ${
              active === p.key ? TONE[p.tone] : "border-border hover:bg-muted/40"
            }`}
          >
            <p className="text-sm font-medium">{p.title}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{p.hint}</p>
          </button>
        ))}
      </div>

      <div className="rounded-lg border divide-y">
        {rows.map((r) => (
          <div key={r.key} className="flex items-center justify-between gap-3 p-3">
            <div>
              <p className="text-sm font-medium">{r.title}</p>
              <p className="text-xs text-muted-foreground">{r.hint}</p>
            </div>
            <Switch
              checked={value[r.key]}
              onCheckedChange={(checked) => onChange({ ...value, [r.key]: checked })}
              aria-label={r.title}
            />
          </div>
        ))}
      </div>

      <p className="text-xs text-muted-foreground">
        Current setting: <span className="font-medium text-foreground">{active ? readerLabel(value) : readerLabel(value)}</span>
      </p>
      {hasNoCredentials(value) && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
          Fingerprint, cards and keypad are all off, so nobody can be enrolled at this door.
        </p>
      )}
    </div>
  );
}

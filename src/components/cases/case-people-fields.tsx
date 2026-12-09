"use client";

/** Editable list of the partners, directors or trustees behind a case. */

import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CASE_PEOPLE_MAX, CASE_PEOPLE_RULES } from "@/lib/constants";
import type { CasePersonInput } from "@/lib/validations";

export function CasePeopleFields({
  entityType, people, onChange,
}: {
  entityType: string | undefined;
  people: CasePersonInput[];
  onChange: (people: CasePersonInput[]) => void;
}) {
  const rule = entityType ? CASE_PEOPLE_RULES[entityType] : undefined;
  const update = (index: number, patch: Partial<CasePersonInput>) =>
    onChange(people.map((p, i) => (i === index ? { ...p, ...patch } : p)));

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {rule ? `Usually at least ${rule.min}. ` : ""}Each person&apos;s identity documents are checked against the name and PAN here.
      </p>
      {people.map((p, i) => (
        <div key={p.id ?? `new-${i}`} className="grid grid-cols-1 gap-2 rounded-md border p-3 sm:grid-cols-[2fr_1.4fr_1fr_auto_auto] sm:items-center">
          <Input value={p.full_name} onChange={(e) => update(i, { full_name: e.target.value })} placeholder={`${rule?.role ?? "Person"} name as on PAN`} aria-label={`Name of person ${i + 1}`} />
          <Input value={p.pan ?? ""} onChange={(e) => update(i, { pan: e.target.value.toUpperCase() })} placeholder="PAN" maxLength={10} aria-label={`PAN of person ${i + 1}`} />
          <Input value={p.aadhaar_last4 ?? ""} onChange={(e) => update(i, { aadhaar_last4: e.target.value.replace(/\D/g, "").slice(0, 4) })} placeholder="Aadhaar last 4" inputMode="numeric" aria-label={`Last four Aadhaar digits of person ${i + 1}`} />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="case-signatory"
              checked={!!p.is_signatory}
              onChange={() => onChange(people.map((q, j) => ({ ...q, is_signatory: j === i })))}
            />
            Signatory
          </label>
          <Button type="button" variant="ghost" size="icon" onClick={() => onChange(people.filter((_, j) => j !== i))} aria-label={`Remove person ${i + 1}`}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" disabled={people.length >= CASE_PEOPLE_MAX} onClick={() => onChange([...people, { full_name: "", is_signatory: people.length === 0 }])}>
        <Plus className="mr-1.5 h-4 w-4" />
        Add {rule?.role.toLowerCase() ?? "person"}
      </Button>
    </div>
  );
}

export function CaseDetailWarnings({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="font-medium">
        {warnings.length} {warnings.length === 1 ? "detail needs" : "details need"} attention. You can still save and continue.
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {warnings.map((w) => <li key={w}>{w}</li>)}
      </ul>
    </div>
  );
}

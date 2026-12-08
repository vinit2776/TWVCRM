"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import type { RecipientEmail } from "@/lib/vo-recipient-email";

interface Props {
  recipient: RecipientEmail;
  name: string;
  caseId: string;
  aggregatorId?: string | null;
  onSaved: (email: string) => void;
}

/** The invoice's recipient. Adding or changing it here updates the partner or the case. */
export function RecipientEmailField({ recipient, name, caseId, aggregatorId, onSaved }: Props) {
  const { email, saveTo, suggestion } = recipient;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const showInput = !!saveTo && (editing || !email);
  const record = saveTo === "aggregator" ? "partner" : "case";

  const save = async (next: string) => {
    setSaving(true);
    try {
      const res = await fetch(saveTo === "aggregator" ? `/api/aggregators/${aggregatorId}` : `/api/cases/${caseId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(saveTo === "aggregator" ? { primary_email: next } : { client_email: next }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.details?.[0]?.message || json?.error || "Could not save the email");
      toast.success(`Email saved on the ${record}`);
      setEditing(false);
      setValue("");
      onSaved(next);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the email");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
        <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <div className="min-w-0 flex-1 text-sm">
          {email ? (
            <>
              <span className="font-medium">{name}</span>
              <span className="text-muted-foreground ml-1.5 break-all">&lt;{email}&gt;</span>
            </>
          ) : (
            <span className="text-amber-600 text-xs">No email on file — invoice will be created but not emailed</span>
          )}
        </div>
        {email && saveTo && !editing && (
          <Button type="button" size="sm" variant="ghost" onClick={() => { setValue(email); setEditing(true); }}>Change</Button>
        )}
      </div>
      {showInput && (
        <>
          <div className="flex gap-2">
            <Input
              type="email"
              aria-label={`${record} email`}
              placeholder={`Add the ${record}'s email`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && value.trim()) void save(value.trim()); }}
            />
            <Button type="button" variant="outline" onClick={() => save(value.trim())} disabled={saving || !value.trim()}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
          </div>
          {suggestion && (
            <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={() => save(suggestion)} disabled={saving}>
              Use {suggestion}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">Saved on the {record} and used for later invoices.</p>
        </>
      )}
      {!saveTo && <p className="text-xs text-muted-foreground">Set on the partner&apos;s Billing Profile tab.</p>}
    </div>
  );
}

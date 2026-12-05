"use client";

/** On the case page: what is still missing before documents can be checked against it. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { CaseDetailWarnings } from "@/components/cases/case-people-fields";
import { caseDetailWarnings, type CaseDetails, type DetailPerson } from "@/lib/case-details-rules";

export function CaseDetailsStatus({ caseId, details }: { caseId: string; details: CaseDetails }) {
  // Null until read, and stays null for anyone not allowed to see the list.
  const [people, setPeople] = useState<DetailPerson[] | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/cases/${caseId}/people`)
      .then(async (res) => {
        const json = res.ok ? await res.json() : null;
        if (live) setPeople(json?.available ? json.data : null);
      })
      .catch(() => {})
      .finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [caseId]);

  if (!ready) return null;
  const warnings = caseDetailWarnings(details, people);
  if (!warnings.length) return null;
  return (
    <div className="space-y-1">
      <CaseDetailWarnings warnings={warnings} />
      <Link href={`/cases/${caseId}/edit`} className="text-sm underline">Complete the case details</Link>
    </div>
  );
}

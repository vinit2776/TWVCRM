"use client";

/** Documents and the compliance checks they settle, on one tab. */

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CaseDocumentsTab } from "@/components/cases/case-documents-tab";
import { CaseComplianceTab } from "@/components/cases/case-compliance-tab";
import { useCaseCompliance } from "@/hooks/use-cases";
import type { CaseCheckWithRequirement } from "@/lib/compliance-evidence-rules";

export function CaseKycTab({ caseId, onCaseChanged }: { caseId: string; onCaseChanged: () => void }) {
  const { data: checks, refetch } = useCaseCompliance(caseId);
  // Each half tells the other to read again after it changes something.
  const [documentsKey, setDocumentsKey] = useState(0);
  const [checksKey, setChecksKey] = useState(0);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Documents</CardTitle>
          <p className="text-xs text-muted-foreground">Each is uploaded and reviewed once. Approving it passes the checks it settles.</p>
        </CardHeader>
        <CardContent>
          <CaseDocumentsTab
            caseId={caseId}
            checks={checks as unknown as CaseCheckWithRequirement[]}
            reloadKey={documentsKey}
            onChanged={() => { refetch(); setChecksKey((k) => k + 1); onCaseChanged(); }}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Compliance checks</CardTitle>
        </CardHeader>
        <CardContent>
          <CaseComplianceTab
            caseId={caseId}
            reloadKey={checksKey}
            onChanged={() => { refetch(); setDocumentsKey((k) => k + 1); onCaseChanged(); }}
          />
        </CardContent>
      </Card>
    </div>
  );
}

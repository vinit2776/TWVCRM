export type ReleaseStage = "not_started" | "ready" | "awaiting_approval" | "returned";

export const RELEASE_STAGE_LABELS: Record<ReleaseStage, string> = {
  not_started: "Release not started",
  ready: "Ready to send for approval",
  awaiting_approval: "Awaiting admin approval",
  returned: "Returned for changes",
};

export interface PendingRelease {
  contractId: string;
  contractNumber: string | null;
  leadId: string;
  customer: string;
  status: "terminated" | "expired";
  endedOn: string | null;
  held: number;
  stage: ReleaseStage;
}

"use client";

import { termLabel } from "@/lib/vo-term";
import { use, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Edit2,
  Trash2,
  Mail,
  Phone,
  Building,
  MapPin,
  RefreshCw,
  User,
  Send,
  Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { StatusBadge } from "@/components/shared/status-badge";
import { Skeleton } from "@/components/shared/loading-skeleton";
import { CaseStatusPipeline } from "@/components/cases/case-status-pipeline";
import { CasePendingItems } from "@/components/cases/case-pending-items";
import { CaseDetailsStatus } from "@/components/cases/case-details-status";
import { CaseKycTab } from "@/components/cases/case-kyc-tab";
import { CaseAgreementTab } from "@/components/cases/case-agreement-tab";
import { SpecialClauseCard, SpecialClauseBadge } from "@/components/contracts/special-clause-card";
import { specialClauseGate } from "@/lib/special-clause/gate";
import { useCurrentUser } from "@/providers/current-user-provider";
import { CaseLeaveAgreementTab } from "@/components/cases/case-leave-agreement-tab";
import { StatementOfAccountButton } from "@/components/leads/statement-of-account-button";
import { CaseBillingTab } from "@/components/cases/case-billing-tab";
import { CaseCommentsTab } from "@/components/cases/case-comments-tab";
import { CaseEmailsTab } from "@/components/cases/case-emails-tab";
import { CaseSubscriptionHistory } from "@/components/cases/case-subscription-history";
import { CaseRenewalTab } from "@/components/cases/case-renewal-tab";
import { CaseStatusTransitionDialog } from "@/components/cases/case-status-transition-dialog";
import { InfoTooltip } from "@/components/ui/info-tooltip";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { useCase } from "@/hooks/use-cases";
import { toast } from "sonner";
import {
  VO_PURPOSE_LABELS,
  ENTITY_TYPE_LABELS,
  CASE_STATUS_LABELS,
} from "@/lib/constants";
import { formatDate, formatCurrency } from "@/lib/utils";
import { caseDisplayName } from "@/lib/case-workflow";
import { caseExpiry } from "@/lib/case-expiry";
import { StartRenewalDialog } from "@/components/cases/start-renewal-dialog";
import { PartnerRenewalDialog } from "@/components/cases/partner-renewal-dialog";
import { CASE_ADDENDUM_ANCHOR_ID, CaseAddendaCard, ChangeClientButton } from "@/components/cases/case-addendum-card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import Link from "next/link";
import { pushTrailEntry } from "@/lib/nav-trail";

export default function CaseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  // The Renewals desk links straight to the Renewal tab, and can open Start renewal.
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab") ?? "";
  // Old links to the separate document and compliance tabs land on the merged one.
  const kycTab = (tab: string) => (tab === "documents" || tab === "compliance" ? "kyc" : tab);
  const initialTab = ["renewal", "agreement", "proposal", "kyc"].includes(kycTab(tabParam)) ? kycTab(tabParam) : "overview";
  const [kycVersion, setKycVersion] = useState(0);
  const [activeTab, setActiveTab] = useState(initialTab);
  const tabsRef = useRef<HTMLDivElement>(null);
  // The tabs sit below the fold, so switching alone looks like nothing happened.
  const goToTab = (tab: string) => {
    setActiveTab(kycTab(tab));
    requestAnimationFrame(() => tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const { data: caseData, loading, refetch } = useCase(id);
  const { user } = useCurrentUser();
  // Special clause not yet approved: neither agreement may be sent, signed or stamped.
  const clauseGate = specialClauseGate(caseData?.special_clause_status);
  const caseAddress = [caseData?.client_address, caseData?.client_city, caseData?.client_state, caseData?.client_pincode].filter(Boolean).join(", ");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [startRenewalOpen, setStartRenewalOpen] = useState(searchParams.get("start_renewal") === "1");
  const [partnerRenewalOpen, setPartnerRenewalOpen] = useState(searchParams.get("partner_renewal") === "1");
  // Bumped after a renewal starts so the Renewal tab reloads its history.
  const [renewalVersion, setRenewalVersion] = useState(0);
  // Bumped when an addendum is created or moves on, so the header button and the Changes to the client card reload.
  const [addendumVersion, setAddendumVersion] = useState(0);
  const onAddendumCreated = () => {
    setAddendumVersion((v) => v + 1);
    setActiveTab("overview");
    setTimeout(() => document.getElementById(CASE_ADDENDUM_ANCHOR_ID)?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
  };

  const handleDelete = async () => {
    setDeleting(true);
    const res = await fetch(`/api/cases/${id}`, { method: "DELETE" });
    if (res.ok) {
      toast.success("Case deleted");
      router.push("/cases");
    } else {
      const err = await res.json();
      toast.error(err.error || "Failed to delete case");
    }
    setDeleting(false);
    setDeleteOpen(false);
  };

  // Only the first read shows the skeleton: a reread must not remount the tabs.
  if (loading && !caseData) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-10 w-full" />
        <div className="grid grid-cols-2 gap-4 mt-8">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      </div>
    );
  }

  if (!caseData) {
    return (
      <div className="text-center py-12">
        <h2 className="text-xl font-semibold">Case not found</h2>
        <Button variant="outline" className="mt-4" onClick={() => router.push("/cases")}>
          Back to Cases
        </Button>
      </div>
    );
  }

  const aggregator = caseData.aggregator as { id: string; name: string; company_name?: string; code: string; billing_method?: string | null } | null;
  // A postpaid partner is invoiced monthly, so its renewal is a confirmation, not a bill.
  const isPostpaidPartner = !!aggregator && aggregator.billing_method === "postpaid";

  return (
    <div className="space-y-6">
      <PageBreadcrumb
        current={{ label: caseDisplayName(caseData) }}
        fallbackParent={{ href: "/cases", label: "Cases" }}
      />
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => router.push("/cases")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-bold">{caseDisplayName(caseData)}</h1>
              <StatusBadge type="case_status" value={caseData.status} />
              <StatusBadge type="vo_purpose" value={caseData.purpose} />
              <SpecialClauseBadge status={caseData.special_clause_status} />
            </div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="font-mono">{caseData.case_number}</span>
              {/* Contact person — secondary to the company in the heading, but
                  still the name staff use on the phone, so keep it visible. */}
              {caseData.client_company_name && caseData.client_name && (
                <>
                  <span>|</span>
                  <span>{caseData.client_name}</span>
                </>
              )}
              <span>|</span>
              {aggregator ? (
                <Link
                  href={`/aggregators/${aggregator.id}`}
                  className="hover:text-foreground hover:underline"
                  onClick={() => pushTrailEntry({ href: `/aggregators/${aggregator.id}`, label: aggregator.name })}
                >
                  {aggregator.company_name || aggregator.name}
                </Link>
              ) : (
                <Badge variant="outline">Direct Client</Badge>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <ChangeClientButton caseId={caseData.id} userRole={user?.role ?? null} refreshKey={addendumVersion} onCreated={onAddendumCreated} />
          <Button
            variant="outline"
            onClick={() => router.push(`/cases/${caseData.id}/edit`)}
          >
            <Edit2 className="mr-2 h-4 w-4" />
            Edit
          </Button>
          <Button
            variant="outline"
            onClick={() => setStatusDialogOpen(true)}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Change Status
          </Button>
          {caseData.status === "intake_received" && (
            <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
              <Trash2 className="mr-2 h-4 w-4" />
              Delete
            </Button>
          )}
        </div>
      </div>

      {/* Status Pipeline */}
      <CaseStatusPipeline
        currentStatus={caseData.status}
        proposalStatus={caseData.agreement?.status}
        agreementStatus={caseData.ll_agreement?.status}
        billingStatus={caseData.billing_statement}
      />

      <CasePendingItems
        caseId={id}
        version={`${caseData.updated_at ?? ""}-${kycVersion}`}
        onOpenTab={goToTab}
        onChangeStatus={() => setStatusDialogOpen(true)}
      />
      <CaseDetailsStatus caseId={id} details={caseData} />

      {/* Expiry band — only once the agreement is live. end_date was
          backfilled for every case from start_date + tenure_months, so a
          pre-active case carries a date for a term that never began and must
          not be presented as an expiry. */}
      {(() => {
        const expiry = caseExpiry(caseData);
        if (expiry.tone === "projected" || !caseData.end_date) return null;
        const tone =
          expiry.tone === "past" ? "border-red-300 bg-red-50 text-red-900"
          : expiry.tone === "urgent" ? "border-red-300 bg-red-50/70 text-red-900"
          : expiry.tone === "soon" ? "border-amber-300 bg-amber-50 text-amber-900"
          : "border-border bg-muted/40";
        return (
          <div className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border-l-4 border px-4 py-3 ${tone}`}>
            <div>
              <p className="text-[0.65rem] font-medium uppercase tracking-wide opacity-70">
                {expiry.tone === "past" ? "Agreement expired" : "Agreement expires"}
              </p>
              <p className="text-lg font-semibold tabular-nums">{formatDate(caseData.end_date)}</p>
            </div>
            <p className="text-sm">{expiry.relative}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => (isPostpaidPartner ? setPartnerRenewalOpen(true) : setStartRenewalOpen(true))}
              className="bg-background"
            >
              <Send className="mr-1.5 h-3.5 w-3.5" />
              {isPostpaidPartner ? "Confirm partner renewal" : "Start renewal"}
            </Button>
          </div>
        );
      })()}

      <PartnerRenewalDialog
        caseId={id}
        open={partnerRenewalOpen}
        onClose={() => setPartnerRenewalOpen(false)}
        onDone={() => {
          refetch();
          setRenewalVersion((v) => v + 1);
        }}
      />

      <StartRenewalDialog
        caseId={id}
        open={startRenewalOpen}
        onClose={() => setStartRenewalOpen(false)}
        onStarted={() => {
          refetch();
          setRenewalVersion((v) => v + 1);
        }}
      />

      {clauseGate.blocked && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
          <Lock className="mt-0.5 h-4 w-4 text-amber-700 shrink-0" />
          <div className="flex-1 text-sm text-amber-900">
            <span className="font-medium">Sending is blocked.</span> {clauseGate.reason} It affects both the proposal and the Leave &amp; License agreement.
          </div>
        </div>
      )}

      <div id="special-clause">
        <SpecialClauseCard
          subject={{ kind: "case", id }}
          status={caseData.special_clause_status}
          locked={caseData.ll_agreement_status === "executed" || caseData.ll_agreement_status === "signing" || caseData.agreement_status === "executed"}
          userRole={user?.role ?? null}
          facts={{
            "Customer": caseData.client_company_name || caseData.client_name || "",
            "Service": VO_PURPOSE_LABELS[caseData.purpose as keyof typeof VO_PURPOSE_LABELS] ?? String(caseData.purpose ?? ""),
            "Licence fee (before tax)": caseData.rate ? formatCurrency(caseData.rate) : "",
            "Term": termLabel(caseData.tenure_months, caseData.tenure_extra_days),
            "Security deposit": caseData.security_deposit ? formatCurrency(caseData.security_deposit) : "None",
          }}
          onChanged={refetch}
        />
      </div>

      <Tabs ref={tabsRef} value={activeTab} onValueChange={setActiveTab} className="scroll-mt-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="subscriptions">Subscriptions</TabsTrigger>
          <TabsTrigger value="renewal">Renewal</TabsTrigger>
          <TabsTrigger value="kyc">KYC &amp; Compliance</TabsTrigger>
          <TabsTrigger value="proposal" className="flex items-center gap-1">Proposal <InfoTooltip text="Commercial offer with pricing and terms for this case" side="bottom" /></TabsTrigger>
          <TabsTrigger value="agreement" className="flex items-center gap-1">Agreement <InfoTooltip text="Formal Leave & License agreement with legal clauses and e-stamping" side="bottom" /></TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
          <TabsTrigger value="comments">Comments</TabsTrigger>
          <TabsTrigger value="emails">Emails</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-6 mt-4">
          <CaseAddendaCard
            caseId={caseData.id} userRole={user?.role ?? null} refreshKey={addendumVersion}
            onChanged={() => { setAddendumVersion((v) => v + 1); refetch(); }}
          />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              {/* Client Info */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Client Information</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                    <InfoRow label="Name" value={caseData.client_name} />
                    <InfoRow label="Entity Type" value={ENTITY_TYPE_LABELS[caseData.client_entity_type]} />
                    <InfoRow icon={Building} label="Company" value={caseData.client_company_name} />
                    <InfoRow icon={Mail} label="Email" value={caseData.client_email} />
                    <InfoRow icon={Phone} label="Phone" value={caseData.client_phone} />
                    <InfoRow label="PAN" value={caseData.client_pan_number} />
                    <InfoRow label="GST" value={caseData.client_gst_number} />
                    <InfoRow label="CIN" value={caseData.client_cin_number} />
                    <InfoRow icon={User} label="Represented By" value={caseData.represented_by_name} />
                    <InfoRow label="Designation" value={caseData.represented_by_designation} />
                  </div>
                </CardContent>
              </Card>

              {/* Address */}
              {(caseData.client_address || caseData.client_city) && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Client Address</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="flex items-start gap-2 text-sm">
                      <MapPin className="h-4 w-4 mt-0.5 text-muted-foreground" />
                      <p>
                        {[
                          caseData.client_address,
                          caseData.client_city,
                          caseData.client_state,
                          caseData.client_pincode,
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </p>
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Commercial */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Commercial Details</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                    <div>
                      <span className="text-muted-foreground block text-xs">Licence fee (before tax)</span>
                      <span className="font-semibold">{caseData.rate ? formatCurrency(caseData.rate) : "Not set"}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-xs">Tenure</span>
                      <span>{termLabel(caseData.tenure_months, caseData.tenure_extra_days)}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-xs">Start Date</span>
                      <span>{caseData.start_date ? formatDate(caseData.start_date) : "TBD"}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-xs">Security Deposit</span>
                      <span>{caseData.security_deposit ? formatCurrency(caseData.security_deposit) : "None"}</span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Notes */}
              {caseData.notes && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Notes</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-sm whitespace-pre-wrap">{caseData.notes}</p>
                  </CardContent>
                </Card>
              )}
            </div>

            {/* Sidebar */}
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Case Details</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Purpose</span>
                    <StatusBadge type="vo_purpose" value={caseData.purpose} />
                  </div>
                  <Separator />
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Status</span>
                    <StatusBadge type="case_status" value={caseData.status} />
                  </div>
                  <Separator />
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Created</span>
                    <span>{formatDate(caseData.created_at)}</span>
                  </div>
                  <Separator />
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Updated</span>
                    <span>{formatDate(caseData.updated_at)}</span>
                  </div>
                  {caseData.activated_at && (
                    <>
                      <Separator />
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Activated</span>
                        <span>{formatDate(caseData.activated_at)}</span>
                      </div>
                    </>
                  )}
                  {caseData.renewal_due_at && (
                    <>
                      <Separator />
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Renewal Due</span>
                        <span>{formatDate(caseData.renewal_due_at)}</span>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>

              {/* AI Metadata */}
              {(() => {
                const meta = caseData.metadata as Record<string, unknown> | null;
                if (!meta?.ai_parsed) return null;
                return (
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">AI Parsing Info</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Confidence</span>
                        <span className="font-medium">
                          {Math.round(((meta.ai_confidence as number) || 0) * 100)}%
                        </span>
                      </div>
                      {Boolean(meta.needs_manual_review) && (
                        <div className="bg-yellow-50 text-yellow-800 text-xs p-2 rounded">
                          Needs manual review
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })()}

              {(caseData.tags ?? []).length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Tags</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-wrap gap-1">
                      {(caseData.tags ?? []).map((tag) => (
                        <span
                          key={tag}
                          className="px-2 py-0.5 bg-muted rounded text-xs"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="subscriptions" className="mt-4">
          <CaseSubscriptionHistory caseId={id} onStartRenewal={() => setStartRenewalOpen(true)} />
        </TabsContent>

        <TabsContent value="renewal" className="mt-4">
          <CaseRenewalTab
            key={renewalVersion}
            caseId={id}
            onStartRenewal={() => setStartRenewalOpen(true)}
            onConfirmPartner={isPostpaidPartner ? () => setPartnerRenewalOpen(true) : undefined}
            onChanged={refetch}
          />
        </TabsContent>

        <TabsContent value="kyc" className="mt-4">
          <CaseKycTab caseId={id} onCaseChanged={() => { refetch(); setKycVersion((v) => v + 1); }} />
        </TabsContent>

        <TabsContent value="proposal" className="mt-4">
          <CaseAgreementTab caseId={id} clauseGate={clauseGate} caseAddress={caseAddress} />
        </TabsContent>

        <TabsContent value="agreement" className="mt-4">
          <CaseLeaveAgreementTab caseId={id} clauseGate={clauseGate} caseAddress={caseAddress} onOpenTab={goToTab} />
        </TabsContent>

        <TabsContent value="billing" className="mt-4">
          <div className="mb-3 flex justify-end">
            <StatementOfAccountButton endpoint={`/api/cases/${id}/statement-of-account`} />
          </div>
          <CaseBillingTab caseId={id} />
        </TabsContent>

        <TabsContent value="comments" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Comments</CardTitle>
            </CardHeader>
            <CardContent>
              <CaseCommentsTab caseId={id} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="emails" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Email Trail</CardTitle>
            </CardHeader>
            <CardContent>
              <CaseEmailsTab caseId={id} />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Status Transition Dialog */}
      <CaseStatusTransitionDialog
        open={statusDialogOpen}
        onOpenChange={setStatusDialogOpen}
        caseId={id}
        currentStatus={caseData.status}
        onSuccess={refetch}
      />

      {/* Delete Dialog */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Case</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete case {caseData.case_number} for {caseDisplayName(caseData)}?
              This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting ? "Deleting..." : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function InfoRow({
  icon: Icon,
  label,
  value,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  label: string;
  value?: string | null;
}) {
  if (!value) return null;
  return (
    <div className="flex items-start gap-2">
      {Icon && <Icon className="h-4 w-4 mt-0.5 text-muted-foreground" />}
      <div>
        <p className="text-muted-foreground text-xs">{label}</p>
        <p>{value}</p>
      </div>
    </div>
  );
}

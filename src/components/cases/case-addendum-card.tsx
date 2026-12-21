"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Download, FileText, Loader2, Mail, Replace, Stamp, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmailDocumentDialog } from "@/components/shared/email-document-dialog";
import { ReportPaymentDialog } from "@/components/queries/report-payment-dialog";
import { NextStepBar } from "@/components/click-confidence/next-step-bar";
import { StampDialog, fileToBase64 } from "@/components/contracts/addendum-card";
import { adhocProformaPdfBase64 } from "@/lib/adhoc-proforma-client";
import { ENTITY_TYPE_LABELS } from "@/lib/constants";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { NextStep } from "@/lib/click-confidence/next-step";
import {
  ADDENDUM_STATUS_LABELS, KIND_LABELS, careOfInText, CARE_OF_MESSAGE, CARE_OF_RE, checklistFor, contextWarnings, findPlaceholders,
  isCompanyLike, isEditable, longDate, type AddendumStatus, type ChangeOfNameKind,
} from "@/lib/addendum/change-of-name";
import {
  CASE_ADDENDUM_FEE_GST_PERCENT, FEE_REASON_MIN, canApproveCaseAddendum, canAuthorCaseAddendum, canSealCaseAddendum,
  canWaiveCaseAddendumFee, feeWithGst, type FeeState,
} from "@/lib/addendum/case-addendum";

interface FeeView {
  amount: number;
  amountWithGst: number;
  state: FeeState;
  label: string;
  gateOpen: boolean;
  gateReason: string | null;
  invoice: { id: string; invoice_number: string | null; status: string; total_amount: number | null; razorpay_link_url: string | null } | null;
  statementId: string | null;
}
interface Addendum {
  id: string;
  addendum_number: number;
  status: AddendumStatus;
  current_text: string;
  reason: string;
  revision: number;
  decision_note: string | null;
  signed_document_id: string | null;
  sealed_document_id: string | null;
  params: { kind?: ChangeOfNameKind; newName: string; entityType?: string; effectiveDate: string };
  created_by_user?: { full_name: string } | null;
  applied_at: string | null;
  fee_waive_reason: string | null;
  fee_override_reason: string | null;
  reference: string;
  fee: FeeView;
  next: NextStep;
}
interface CaseInfo {
  case_number: string;
  client_name: string | null;
  client_company_name: string | null;
  client_entity_type: string | null;
  client_pan_number: string | null;
}
interface ListData { addenda: Addendum[]; case: CaseInfo; canStart: boolean; whyNot: string | null; defaultFee: number }
interface Detail { revisions: { revision: number }[]; applyPreview: { field: string; label: string; before: string | null; after: string | null }[] }

export const CASE_ADDENDUM_ANCHOR_ID = "changes-to-the-client";

const BADGE: Record<AddendumStatus, string> = {
  draft: "bg-slate-100 text-slate-700 border-slate-200",
  pending_approval: "bg-amber-100 text-amber-800 border-amber-200",
  changes_requested: "bg-red-100 text-red-800 border-red-200",
  approved: "bg-indigo-100 text-indigo-800 border-indigo-200",
  signed: "bg-indigo-100 text-indigo-800 border-indigo-200",
  sealed: "bg-green-100 text-green-800 border-green-200",
  applied: "bg-green-100 text-green-800 border-green-200",
  withdrawn: "bg-slate-100 text-slate-500 border-slate-200",
};
const SIGNING_PLACEHOLDER = "[date of signing]";

/** The entity type is stored as a code (pvt_ltd); show it the way the rest of the app does. */
const showValue = (field: string, v: string | null) => (v && field === "client_entity_type" ? ENTITY_TYPE_LABELS[v] ?? v : v);

function useAddenda(caseId: string, refreshKey: number) {
  const [data, setData] = useState<ListData | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    const res = await fetch(`/api/cases/${caseId}/addenda`);
    if (res.ok) setData((await res.json()).data);
    setLoading(false);
  }, [caseId]);
  useEffect(() => { load(); }, [load, refreshKey]);
  return { data, loading, load };
}

/**
 * The header button on a live case. It shows only when the case has a signed agreement, is not closed and has no open
 * addendum (an open one is already on the Changes to the client card). Opens the create form from any tab.
 */
export function ChangeClientButton({ caseId, userRole, refreshKey, onCreated }: { caseId: string; userRole: string | null; refreshKey: number; onCreated: () => void }) {
  const { data } = useAddenda(caseId, refreshKey);
  const [open, setOpen] = useState(false);
  if (!data?.canStart || !canAuthorCaseAddendum(userRole)) return null;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Replace className="mr-2 h-4 w-4" />
        Change name or entity
      </Button>
      {open && (
        <CreateDialog
          caseId={caseId} info={data.case} defaultFee={data.defaultFee}
          onClose={() => setOpen(false)}
          onCreated={() => { setOpen(false); onCreated(); }}
        />
      )}
    </>
  );
}

/** The card on the Overview tab. Appears once the case has an addendum. */
export function CaseAddendaCard({ caseId, userRole, refreshKey, onChanged }: { caseId: string; userRole: string | null; refreshKey: number; onChanged: () => void }) {
  const { data, load } = useAddenda(caseId, refreshKey);
  const [openId, setOpenId] = useState<string | null>(null);
  const addenda = useMemo(() => data?.addenda ?? [], [data]);

  // Open the live addendum by default, and the one just created.
  useEffect(() => {
    if (openId || addenda.length === 0) return;
    const live = [...addenda].reverse().find((a) => !["applied", "withdrawn"].includes(a.status));
    setOpenId((live ?? addenda[addenda.length - 1]).id);
  }, [addenda, openId]);

  if (!data || addenda.length === 0) return null;
  const refresh = () => { load(); onChanged(); };

  return (
    <Card id={CASE_ADDENDUM_ANCHOR_ID} className="scroll-mt-4">
      <CardHeader className="flex flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">Changes to the client</CardTitle>
        <p className="text-muted-foreground flex-1 text-sm">Written changes to the client&apos;s name or entity type, signed by the customer and sealed by TWV. The dates and fees already paid do not change.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {[...addenda].reverse().map((a) => (
          <div key={a.id} className="rounded-lg border">
            <button className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left" onClick={() => setOpenId(openId === a.id ? null : a.id)}>
              <FileText className="text-muted-foreground h-4 w-4" />
              <span className="font-medium">Addendum {a.addendum_number} · {a.params.kind === "same_entity" ? "Name change" : "Entity change"}</span>
              <Badge variant="secondary" className={BADGE[a.status]}>{ADDENDUM_STATUS_LABELS[a.status]}</Badge>
              <span className="text-muted-foreground ml-auto text-xs">to {a.params.newName} from {formatDate(a.params.effectiveDate)}</span>
            </button>
            {openId === a.id && <AddendumPanel caseId={caseId} a={a} userRole={userRole} onChanged={refresh} />}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function CreateDialog({ caseId, info, defaultFee, onClose, onCreated }: { caseId: string; info: CaseInfo; defaultFee: number; onClose: () => void; onCreated: () => void }) {
  const nextMonth = useMemo(() => { const d = new Date(); d.setMonth(d.getMonth() + 1, 1); return d.toISOString().slice(0, 10); }, []);
  const [kind, setKind] = useState<ChangeOfNameKind | null>(null);
  const [f, setF] = useState({
    newName: "", entityType: "pvt_ltd", gstin: "", pan: "", cin: "", registeredAddress: "", signatoryName: "", signatoryDesignation: "",
    effectiveDate: nextMonth, depositCarriesOver: true, companyTakesEarlierDues: false, outgoingAddress: "",
    outgoingIsEntity: false, outgoingSignatoryName: "", outgoingSignatoryDesignation: "",
  });
  const [fee, setFee] = useState(String(defaultFee));
  const [reason, setReason] = useState("");
  const [docs, setDocs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const checklist = kind ? checklistFor(kind, f.outgoingIsEntity) : [];
  const missing = checklist.filter((d) => !docs.includes(d));
  const same = kind === "same_entity";
  const currentType = info.client_entity_type || "other";
  const careOfBadForm = isCompanyLike(same ? currentType : f.entityType, f.newName) && CARE_OF_RE.test(f.registeredAddress);
  const warnings = kind ? contextWarnings(kind, f.pan, info.client_pan_number, f.entityType, info.client_entity_type) : [];
  const currentName = info.client_company_name?.trim() || info.client_name?.trim() || "";
  const feeNum = Number(fee);
  const feeOk = fee.trim() !== "" && Number.isFinite(feeNum) && feeNum >= 0;

  async function create() {
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${caseId}/addenda`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purpose: "change_of_name", reason, fee_amount: feeNum, params: { ...f, kind, entityType: same ? currentType : f.entityType, docsHeld: docs } }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return void toast.error(j.error ?? "Could not create the addendum");
      toast.success("Draft ready. Review and edit the wording.");
      onCreated();
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>Change name or entity type</DialogTitle></DialogHeader>
        <div className="space-y-2 rounded-lg border bg-slate-50 p-3">
          <p className="text-sm font-medium">What is changing?</p>
          {currentName && <p className="text-muted-foreground text-xs">The case is currently in the name of <b>{currentName}</b>{info.client_entity_type ? ` (${ENTITY_TYPE_LABELS[info.client_entity_type] ?? info.client_entity_type})` : ""}.</p>}
          {(Object.keys(KIND_LABELS) as ChangeOfNameKind[]).map((k) => (
            <label key={k} className="flex items-start gap-2 text-sm">
              <input type="radio" name="kind" className="mt-1" checked={kind === k} onChange={() => setKind(k)} />
              <span>
                {k === "same_entity" ? "Only the name changes (the same person or company, renamed)" : "The entity type changes, or a different party takes over (for example a partnership becoming a company)"}
                {k === "new_entity" && <span className="text-muted-foreground block text-xs">The outgoing party signs too, and the new party&apos;s papers are needed.</span>}
                {k === "same_entity" && <span className="text-muted-foreground block text-xs">Nothing is assigned. A shorter addendum with two signatures.</span>}
              </span>
            </label>
          ))}
        </div>
        {kind && (<>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label>{same ? "New name" : "New legal name"}</Label><Input value={f.newName} onChange={set("newName")} /></div>
          {!same && (
            <div className="space-y-1"><Label>New entity type</Label>
              <select className="border-input h-9 w-full rounded-md border bg-transparent px-3 text-sm" value={f.entityType} onChange={set("entityType")}>
                {Object.entries(ENTITY_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></div>
          )}
          <div className="space-y-1"><Label>GSTIN</Label><Input value={f.gstin} onChange={set("gstin")} placeholder="optional" /></div>
          <div className="space-y-1"><Label>PAN{same ? " (if re-issued)" : ""}</Label><Input value={f.pan} onChange={set("pan")} placeholder="optional" /></div>
          <div className="space-y-1"><Label>CIN / registration no.</Label><Input value={f.cin} onChange={set("cin")} placeholder="optional" /></div>
          <div className="space-y-1"><Label>Effective from (first invoice in the new name)</Label><Input type="date" value={f.effectiveDate} onChange={set("effectiveDate")} /></div>
          <div className="space-y-1 sm:col-span-2"><Label>{same ? "Address" : "Registered address"}</Label><Input value={f.registeredAddress} onChange={set("registeredAddress")} />
            {careOfBadForm && <p className="flex items-start gap-1 text-xs text-red-700"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{CARE_OF_MESSAGE}</p>}
            <p className="text-muted-foreground text-xs">Printed in the addendum only. The case&apos;s address is not changed here.</p></div>
          {!same && (<>
            <div className="space-y-1"><Label>Who is the outgoing party?</Label>
              <select className="border-input h-9 w-full rounded-md border bg-transparent px-3 text-sm" value={String(f.outgoingIsEntity)} onChange={(e) => setF({ ...f, outgoingIsEntity: e.target.value === "true" })}>
                <option value="false">An individual (becoming a company, firm or other entity)</option><option value="true">An entity (a firm or company is changing or being replaced)</option></select></div>
            <div className="space-y-1"><Label>Outgoing party&apos;s address</Label><Input value={f.outgoingAddress} onChange={set("outgoingAddress")} /></div>
            {f.outgoingIsEntity && (<>
              <div className="space-y-1"><Label>Signs for the outgoing entity</Label><Input value={f.outgoingSignatoryName} onChange={set("outgoingSignatoryName")} /></div>
              <div className="space-y-1"><Label>Their designation</Label><Input value={f.outgoingSignatoryDesignation} onChange={set("outgoingSignatoryDesignation")} /></div>
            </>)}
          </>)}
          <div className="space-y-1"><Label>Authorised signatory</Label><Input value={f.signatoryName} onChange={set("signatoryName")} /></div>
          <div className="space-y-1"><Label>Designation</Label><Input value={f.signatoryDesignation} onChange={set("signatoryDesignation")} /></div>
          {!same && (
            <div className="space-y-1"><Label>Dues before the effective date</Label>
              <select className="border-input h-9 w-full rounded-md border bg-transparent px-3 text-sm" value={String(f.companyTakesEarlierDues)} onChange={(e) => setF({ ...f, companyTakesEarlierDues: e.target.value === "true" })}>
                <option value="false">Stay with the outgoing party</option><option value="true">New party takes them over</option></select></div>
          )}
          <div className="space-y-1"><Label>Name change fee (before GST)</Label>
            <Input type="number" min={0} step="1" value={fee} onChange={(e) => setFee(e.target.value)} />
            <p className="text-muted-foreground text-xs">{feeOk ? `${formatCurrency(feeWithGst(feeNum))} with ${CASE_ADDENDUM_FEE_GST_PERCENT}% GST. Invoiced when the addendum is approved.` : "Enter 0 for no fee."}</p></div>
          <div className="space-y-1 sm:col-span-2"><Label>Why is this needed? (internal, never printed)</Label><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        </div>
        {warnings.map((w) => <p key={w} className="flex items-start gap-1 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</p>)}
        <div className="rounded-lg border p-3">
          <p className="mb-1 text-sm font-medium">Papers received</p>
          {checklist.map((d) => (
            <label key={d} className="flex items-center gap-2 py-0.5 text-sm">
              <input type="checkbox" checked={docs.includes(d)} onChange={() => setDocs(docs.includes(d) ? docs.filter((x) => x !== d) : [...docs, d])} />{d}
            </label>
          ))}
          {missing.length > 0 && <p className="mt-2 flex items-start gap-1 text-xs text-amber-700"><AlertTriangle className="mt-0.5 h-3.5 w-3.5" />Not yet received: {missing.join("; ")}. This does not stop the draft. Upload them on the KYC tab.</p>}
        </div>
        </>)}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={create} disabled={busy || careOfBadForm || !kind || !f.newName || !f.signatoryName || !feeOk || (kind === "new_entity" && f.outgoingIsEntity && !f.outgoingSignatoryName) || reason.trim().length < 5}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Draft addendum
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddendumPanel({ caseId, a, userRole, onChanged }: { caseId: string; a: Addendum; userRole: string | null; onChanged: () => void }) {
  const url = `/api/cases/${caseId}/addenda/${a.id}`;
  const [text, setText] = useState(a.current_text);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [sendingBack, setSendingBack] = useState(false);
  const [stamping, setStamping] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [pdfKey, setPdfKey] = useState(0);
  const [sendTick, setSendTick] = useState(0);
  const dirty = text !== a.current_text;
  const open = findPlaceholders(text);
  const careOfBad = careOfInText(text, a.params);

  useEffect(() => { setText(a.current_text); }, [a.current_text]);
  useEffect(() => { fetch(url).then((r) => r.ok ? r.json() : null).then((j) => j && setDetail(j.data)); }, [url, a.status, a.fee.state]);

  async function act(body: Record<string, unknown>, ok: string): Promise<boolean> {
    setBusy(true);
    try {
      const res = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(j.error ?? "That did not work. Try again."); return false; }
      if (j.warning) toast.warning(j.warning); else toast.success(ok);
      setSendingBack(false); setWithdrawing(false); setNote(""); setPdfKey((k) => k + 1); onChanged();
      return true;
    } finally { setBusy(false); }
  }
  async function uploadSigned(file: File) {
    setBusy(true);
    try {
      const res = await fetch(`${url}/signed`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pdfBase64: await fileToBase64(file) }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return void toast.error(j.error ?? "Upload failed");
      toast.success("Signed copy uploaded"); onChanged();
    } finally { setBusy(false); }
  }

  const editable = isEditable(a.status) && canAuthorCaseAddendum(userRole);
  const status = a.status;
  const canAuthor = canAuthorCaseAddendum(userRole);
  const feeUnsent = a.fee.invoice?.status === "draft" && a.fee.state !== "paid" && a.fee.state !== "waived";
  const submitBlock = open.length > 0 ? `Fill in ${open.join(", ")} first.` : careOfBad ? CARE_OF_MESSAGE : null;
  async function saveAndSubmit() {
    if (dirty && !(await act({ action: "save", text }, "Saved as a new revision"))) return;
    await act({ action: "submit" }, "Submitted for approval");
  }
  // The button for the step the bar names, so the person whose turn it is does not have to look for it.
  let barActions: ReactNode = null;
  if ((status === "draft" || status === "changes_requested") && canAuthor) {
    barActions = (
      <div className="space-y-1">
        <Button size="sm" disabled={busy || !!submitBlock} onClick={saveAndSubmit}>{dirty ? "Save and submit for approval" : "Submit for approval"}</Button>
        {submitBlock && <p className="text-xs text-amber-800">{submitBlock}</p>}
        {!submitBlock && <p className="text-muted-foreground text-xs">Nothing goes to the customer yet. An approver reads it first.</p>}
      </div>
    );
  } else if (status === "pending_approval" && canApproveCaseAddendum(userRole)) {
    barActions = (
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => act({ action: "approve" }, "Approved. The fee invoice is raised. Print the PDF for the customer to sign.")}>Approve</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { setSendingBack(true); document.getElementById(`approve-box-${a.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>Send back</Button>
      </div>
    );
  } else if (status === "approved" && canAuthor && feeUnsent) {
    barActions = <Button size="sm" onClick={() => setSendTick((t) => t + 1)}>Send payment link</Button>;
  } else if (status === "approved" && canAuthor && !a.signed_document_id) {
    barActions = (
      <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border bg-white px-3 py-1.5 text-sm">
        <Upload className="h-4 w-4" />Upload customer-signed PDF
        <input type="file" accept="application/pdf" className="hidden" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadSigned(f); e.target.value = ""; }} />
      </label>
    );
  } else if (status === "signed" && canSealCaseAddendum(userRole)) {
    barActions = <Button size="sm" onClick={() => setStamping(true)}><Stamp className="mr-1 h-4 w-4" />Stamp &amp; seal</Button>;
  } else if (status === "sealed" && canSealCaseAddendum(userRole) && a.fee.gateOpen) {
    barActions = <Button size="sm" disabled={busy} onClick={() => act({ action: "apply" }, "Applied. Future invoices use the new details.")}>Apply the change</Button>;
  }
  const live = !["applied", "withdrawn"].includes(status);

  return (
    <div className="space-y-3 border-t p-3">
      {live && <NextStepBar next={a.next} actions={barActions} />}
      {a.decision_note && status === "changes_requested" && <div className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800">Sent back: {a.decision_note}</div>}

      <FeeStrip sendTick={sendTick} caseId={caseId} addendumNumber={a.addendum_number} status={status} fee={a.fee} userRole={userRole} act={act} busy={busy} onChanged={onChanged} />

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="space-y-2">
          <Label>Addendum wording{editable ? " (editable)" : " (locked)"}</Label>
          <Textarea className="min-h-[380px] font-serif text-sm leading-relaxed" value={text} readOnly={!editable} onChange={(e) => setText(e.target.value)} />
          {open.length > 0 && editable && <p className="flex items-start gap-1 text-xs text-amber-700"><AlertTriangle className="mt-0.5 h-3.5 w-3.5" />Fill in {open.join(", ")} before submitting.</p>}
          {editable && careOfBad && <p className="flex items-start gap-1 text-xs text-red-700"><AlertTriangle className="mt-0.5 h-3.5 w-3.5" />{CARE_OF_MESSAGE} Edit the new party&apos;s line above, then save.</p>}
          {editable && text.includes(SIGNING_PLACEHOLDER) && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Label htmlFor={`sign-date-${a.id}`} className="text-xs">Date of signing</Label>
              <Input id={`sign-date-${a.id}`} type="date" className="h-8 w-44" onChange={(e) => e.target.value && setText((t) => t.split(SIGNING_PLACEHOLDER).join(longDate(e.target.value)))} />
              <span className="text-muted-foreground text-xs">Fills it into the wording. Save changes, then submit.</span>
            </div>
          )}
          {editable && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={!dirty || busy} onClick={() => act({ action: "save", text }, "Saved as a new revision")}>Save changes</Button>
              <Button size="sm" disabled={busy || dirty || open.length > 0 || careOfBad} onClick={() => act({ action: "submit" }, "Submitted for approval")}>Submit for approval</Button>
              {dirty && <span className="text-muted-foreground self-center text-xs">Save before submitting.</span>}
            </div>
          )}
        </div>
        <div className="space-y-2">
          <Label>PDF preview</Label>
          <iframe key={pdfKey + a.revision + status} src={`${url}/pdf#toolbar=0`} className="h-[420px] w-full rounded-md border" title="Addendum PDF" />
          <a className="inline-flex items-center gap-1 text-sm underline" href={`${url}/pdf`} target="_blank" rel="noreferrer"><Download className="h-3.5 w-3.5" />Open / print PDF</a>
          {detail && <p className="text-muted-foreground text-xs">Revisions: {detail.revisions.map((r) => `#${r.revision}`).join(", ")}{a.created_by_user?.full_name ? ` · started by ${a.created_by_user.full_name}` : ""}</p>}
        </div>
      </div>

      {status === "pending_approval" && (canApproveCaseAddendum(userRole) ? (
        <div id={`approve-box-${a.id}`} className="space-y-2 rounded-md border bg-slate-50 p-3">
          <p className="text-sm">Read the wording, then approve it or send it back. Approving locks the text and raises the fee invoice.</p>
          <p className="text-muted-foreground text-xs">A sales rep or an admin can approve their own draft. A manager needs someone else to approve it.</p>
          {sendingBack && <Input placeholder="What should change?" value={note} onChange={(e) => setNote(e.target.value)} />}
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => act({ action: "approve" }, "Approved. The fee invoice is raised. Print the PDF for the customer to sign.")}>Approve</Button>
            {!sendingBack ? <Button size="sm" variant="outline" onClick={() => setSendingBack(true)}>Send back</Button>
              : <Button size="sm" variant="outline" disabled={busy || note.trim().length < 5} onClick={() => act({ action: "send_back", note }, "Sent back")}>Confirm send back</Button>}
          </div>
        </div>
      ) : <p className="text-sm text-amber-700">Waiting for a sales rep, manager or admin to approve.</p>)}

      {status === "approved" && canAuthorCaseAddendum(userRole) && (
        <div className="space-y-2 rounded-md border bg-indigo-50 p-3">
          <p className="text-sm">Print the PDF. The customer&apos;s signatories sign it (with the company stamp where there is one). Scan it and upload it here. TWV signs after this.</p>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border bg-white px-3 py-1.5 text-sm">
            <Upload className="h-4 w-4" />Upload customer-signed PDF
            <input type="file" accept="application/pdf" className="hidden" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadSigned(f); e.target.value = ""; }} />
          </label>
        </div>
      )}

      {status === "signed" && (canSealCaseAddendum(userRole)
        ? <div className="flex items-center gap-3 rounded-md border bg-indigo-50 p-3"><p className="flex-1 text-sm">The customer&apos;s signed copy is on file. Place TWV&apos;s signature and seal on it.</p><Button size="sm" onClick={() => setStamping(true)}><Stamp className="mr-1 h-4 w-4" />Stamp &amp; seal</Button></div>
        : <p className="text-sm text-amber-700">Waiting for an admin to stamp and seal.</p>)}

      {status === "sealed" && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm font-medium text-amber-800">One step left: apply the change to the case.</p>
          <p className="text-xs text-amber-800">A separate click on purpose, so invoices never change by accident. Invoices dated before {formatDate(a.params.effectiveDate)} keep the old name. The start date, end date, tenure and the fees already paid stay as they are.</p>
          {detail && detail.applyPreview.length > 0 && (
            <table className="w-full text-sm"><thead><tr className="text-muted-foreground text-left text-xs"><th>Field</th><th>Now</th><th>After</th></tr></thead>
              <tbody>{detail.applyPreview.map((r) => <tr key={r.field}><td>{r.label}</td><td>{showValue(r.field, r.before) ?? "(blank)"}</td><td className="font-medium">{showValue(r.field, r.after) ?? "(cleared)"}</td></tr>)}</tbody></table>
          )}
          {detail && detail.applyPreview.some((r) => r.after === null) && <p className="text-xs text-red-700">A field shown as cleared belonged to the old party and none was given for the new one. Add it from Edit afterwards.</p>}
          {!a.fee.gateOpen && <p className="flex items-start gap-1 text-xs text-red-700"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{a.fee.gateReason}</p>}
          {canSealCaseAddendum(userRole)
            ? (a.fee.gateOpen && <Button size="sm" disabled={busy} onClick={() => act({ action: "apply" }, "Applied. Future invoices use the new details.")}>Apply the change</Button>)
            : <p className="text-xs">An admin applies this.</p>}
        </div>
      )}

      {status === "applied" && (
        <p className="flex items-center gap-1 text-sm text-green-700"><CheckCircle2 className="h-4 w-4" />Applied{a.applied_at ? ` on ${formatDate(a.applied_at)}` : ""}. The case now carries the new details.</p>
      )}

      {["draft", "pending_approval", "changes_requested", "approved", "signed"].includes(status) && canAuthorCaseAddendum(userRole) && (
        withdrawing ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800">
            <span>Withdraw this addendum? It cannot be restarted; you would create a new one. An unpaid fee invoice is cancelled.</span>
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => act({ action: "withdraw" }, "Withdrawn")}>Yes, withdraw</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setWithdrawing(false)}>Keep it</Button>
          </div>
        ) : (
          <button className="text-muted-foreground text-xs underline" disabled={busy} onClick={() => setWithdrawing(true)}>Withdraw addendum</button>
        )
      )}
      {stamping && a.signed_document_id && <StampDialog url={url} documentId={a.signed_document_id} onClose={() => setStamping(false)} onDone={() => { setStamping(false); onChanged(); }} />}
    </div>
  );
}

/** The name change fee: where it stands, and the actions that move it on. Payment itself follows the usual invoice path. */
function FeeStrip({ sendTick, caseId, addendumNumber, status, fee, userRole, act, busy, onChanged }: {
  sendTick: number; caseId: string; addendumNumber: number; status: AddendumStatus; fee: FeeView; userRole: string | null;
  act: (body: Record<string, unknown>, ok: string) => Promise<boolean>; busy: boolean; onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(String(fee.amount));
  const [waiving, setWaiving] = useState(false);
  const [overriding, setOverriding] = useState(false);
  const [reason, setReason] = useState("");
  const [sendOpen, setSendOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [billsTo, setBillsTo] = useState<{ email: string | null; phone: string | null } | null>(null);
  const closed = status === "applied" || status === "withdrawn";
  const invoice = fee.invoice;
  const open = !!invoice && invoice.status !== "paid" && invoice.status !== "cancelled";
  const canAuthor = canAuthorCaseAddendum(userRole);
  const amountNum = Number(amount);

  useEffect(() => { setAmount(String(fee.amount)); }, [fee.amount]);
  useEffect(() => { if (sendTick > 0) setSendOpen(true); }, [sendTick]);
  useEffect(() => {
    if (!sendOpen || billsTo) return;
    fetch(`/api/cases/${caseId}/adhoc-invoices`).then((r) => r.ok ? r.json() : null).then((j) => j && setBillsTo({ email: j.data.billsTo?.email ?? null, phone: j.data.billsTo?.phone ?? null }));
  }, [sendOpen, billsTo, caseId]);

  const reasonOk = reason.trim().length >= FEE_REASON_MIN;
  const done = fee.state === "paid" || fee.state === "waived";

  // The invoice exists but the customer has not been sent it: this is the next thing to do, so say so and lead with the button.
  const unsent = open && invoice?.status === "draft" && canAuthor && !closed;
  return (
    <div className={`space-y-2 rounded-md border p-3 ${unsent ? "border-amber-300 bg-amber-50" : ""}`}>
      {unsent && <p className="text-sm font-medium text-amber-900">Next: send the customer the payment link. You will see the email, who it goes to and can add a CC before it goes.</p>}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-muted-foreground text-xs">Name change fee</p>
          <p className="flex items-center gap-1.5 text-sm font-medium">
            {done ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : <FileText className="text-muted-foreground h-4 w-4" />}
            {fee.label}
          </p>
          <p className="text-muted-foreground text-xs">
            {fee.amount > 0 ? `${formatCurrency(fee.amountWithGst)} with GST (${formatCurrency(fee.amount)} + ${CASE_ADDENDUM_FEE_GST_PERCENT}%)` : "No fee"}
            {invoice?.invoice_number ? ` · ${invoice.invoice_number}` : ""}
            {fee.state === "not_raised" && !closed ? " · raised when the addendum is approved" : ""}
          </p>
        </div>
        {!closed && (
          <div className="flex flex-wrap gap-2">
            {unsent && !editing && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Change amount</Button>}
            {open && canAuthor && <Button size="sm" variant={unsent ? "default" : "outline"} onClick={() => setSendOpen(true)}><Mail className="mr-1 h-4 w-4" />{invoice?.status === "draft" ? "Send payment link" : "Resend link"}</Button>}
            {open && fee.statementId && <Button size="sm" variant="outline" onClick={() => setReportOpen(true)}>Report paid</Button>}
            {["approved", "signed", "sealed"].includes(status) && canAuthor && (fee.state === "not_raised" || fee.state === "cancelled") && fee.amount > 0 && (
              <Button size="sm" disabled={busy} onClick={() => act({ action: "raise_fee" }, "Fee invoice raised")}>Raise fee</Button>
            )}
          </div>
        )}
      </div>
      {open && !fee.statementId && <p className="text-muted-foreground text-xs">Send the link first. Once the invoice is sent, a payment made another way can be reported to accounts from here.</p>}
      {fee.state === "reported" && <p className="text-xs text-amber-700">A payment was reported. Accounts confirms it from the report, then it shows here as confirmed.</p>}
      {fee.state === "waived" && <p className="text-muted-foreground text-xs">Waived by a manager or admin with a reason, kept in the audit trail.</p>}

      {!closed && !done && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {(!invoice || unsent) && canAuthor && !editing && ["draft", "changes_requested", "pending_approval", "approved", "signed"].includes(status) && (
            <button className="text-muted-foreground underline" onClick={() => setEditing(true)}>Change the fee</button>
          )}
          {canWaiveCaseAddendumFee(userRole) && !waiving && <button className="text-muted-foreground underline" onClick={() => { setWaiving(true); setOverriding(false); setReason(""); }}>Waive the fee</button>}
          {canSealCaseAddendum(userRole) && !fee.gateOpen && ["approved", "signed", "sealed"].includes(status) && !overriding && (
            <button className="text-muted-foreground underline" onClick={() => { setOverriding(true); setWaiving(false); setReason(""); }}>Let Apply go ahead without the fee</button>
          )}
        </div>
      )}

      {editing && (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="number" min={0} step="1" className="h-8 w-32" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <span className="text-muted-foreground text-xs">
            before GST
            {Number.isFinite(amountNum) && amountNum >= 0 && ` + ${CASE_ADDENDUM_FEE_GST_PERCENT}% GST ${formatCurrency(feeWithGst(amountNum) - Math.round(amountNum * 100) / 100)} = `}
            {Number.isFinite(amountNum) && amountNum >= 0 && <strong className="text-foreground">{formatCurrency(feeWithGst(amountNum))}</strong>}
          </span>
          <Button size="sm" disabled={busy || !Number.isFinite(amountNum) || amountNum < 0 || (!!invoice && amountNum === 0)} onClick={async () => { await act({ action: "set_fee", amount: amountNum }, "Fee changed. The invoice and its GST are updated."); setEditing(false); }}>Save fee</Button>
          <Button size="sm" variant="outline" onClick={() => { setEditing(false); setAmount(String(fee.amount)); }}>Cancel</Button>
        </div>
      )}
      {(waiving || overriding) && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-2">
          <p className="text-xs text-amber-800">
            {waiving ? "Waive the fee. An unpaid fee invoice is cancelled. Give a reason." : "Apply will not wait for accounts to confirm the fee. Give a reason."}
          </p>
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={`At least ${FEE_REASON_MIN} characters`} />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !reasonOk} onClick={async () => { await act({ action: waiving ? "waive_fee" : "override_fee_gate", reason: reason.trim() }, waiving ? "Fee waived" : "Apply no longer waits for the fee"); setWaiving(false); setOverriding(false); }}>
              {waiving ? "Waive the fee" : "Allow Apply"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => { setWaiving(false); setOverriding(false); }}>Cancel</Button>
          </div>
        </div>
      )}

      {sendOpen && invoice && (
        <EmailDocumentDialog
          open={sendOpen}
          onOpenChange={setSendOpen}
          documentType="invoice"
          documentId={invoice.id}
          documentNumber={invoice.invoice_number ?? ""}
          leadEmail={billsTo?.email ?? undefined}
          leadPhone={billsTo?.phone ?? undefined}
          onGeneratePDF={() => adhocProformaPdfBase64(invoice.id)}
          onSuccess={onChanged}
          preview={{
            subject: `Invoice ${invoice.invoice_number ?? ""} — Name change fee, addendum ADD-${addendumNumber} — The WorkVilla`,
            lines: [
              { label: "Amount due", value: `${formatCurrency(fee.amountWithGst)} (${formatCurrency(fee.amount)} + ${CASE_ADDENDUM_FEE_GST_PERCENT}% GST)` },
              { label: "For", value: "Change of name or entity type on the agreement" },
              { label: "Reference", value: invoice.invoice_number ?? "" },
            ],
            attachment: `Proforma invoice ${invoice.invoice_number ?? ""} (PDF)`,
            note: "The email carries a Pay online button (Razorpay) and our bank transfer details. Wrong amount? Close this and use Change amount; the GST updates with it.",
          }}
        />
      )}
      {reportOpen && fee.statementId && (
        <ReportPaymentDialog
          open={reportOpen} onOpenChange={setReportOpen} entityType="billing_statement" entityId={fee.statementId}
          partyLabel={`Name change fee · ${invoice?.invoice_number ?? ""}`}
          suggestedAmount={fee.amountWithGst}
          onReported={onChanged}
        />
      )}
    </div>
  );
}

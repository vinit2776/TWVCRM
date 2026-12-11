"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Loader2, Upload, CheckCircle, XCircle, Eye,
  Smartphone, CreditCard, ImageIcon, Maximize2, X, Camera,
} from "lucide-react";
import { toast } from "sonner";
import { prepareUpload, UploadTooLargeError } from "@/lib/uploads/upload-gate";
import { InfoTooltip } from "@/components/ui/info-tooltip";
import { createClient } from "@/lib/supabase/client";
import { formatCurrency } from "@/lib/utils";
import { bookingPaymentTolerance, canCancelReportedPayment, isCancelledPayment } from "@/lib/booking-payment-rules";
import {
  BOOKING_PAYMENT_RECORD_STATUS_LABELS,
  BOOKING_PAYMENT_RECORD_STATUS_COLORS,
  BOOKING_PAYMENT_MODE_LABELS,
} from "@/lib/constants";
import type { BookingPayment } from "@/types";

interface CollectPaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookingId: string;
  bookingReference?: string;
  totalAmount: number;
  /** A payment was recorded or the dialog was finished. The booking page also emails the customer from this. */
  onSuccess: () => void;
  /** Payments changed without anything to tell the customer (e.g. a reported payment was cancelled). Refresh only. */
  onPaymentsChanged?: () => void;
  upiId?: string;
  upiQrCodePath?: string;
  /** Count only this payer's payments against `totalAmount` (the attendee's extras). */
  payerOnly?: "customer";
}

export function CollectPaymentDialog({
  open,
  onOpenChange,
  bookingId,
  bookingReference = "",
  totalAmount,
  onSuccess,
  onPaymentsChanged,
  upiId = "",
  upiQrCodePath = "",
  payerOnly,
}: CollectPaymentDialogProps) {
  const [payments, setPayments] = useState<BookingPayment[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [paymentMode, setPaymentMode] = useState<string>("upi");
  const [amount, setAmount] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null);
  const [screenshotPreview, setScreenshotPreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  // "Take photo" only makes sense on a touch device; on a desktop the capture
  // attribute just opens a file picker, so the button would be misleading.
  const [hasTouchCamera, setHasTouchCamera] = useState(false);
  useEffect(() => {
    setHasTouchCamera(window.matchMedia("(pointer: coarse)").matches);
  }, []);

  // QR code signed URL & lightbox
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [qrZoomed, setQrZoomed] = useState(false);

  // Payment-proof screenshot lightbox (payment history "View" + verify dialog thumbnail)
  const [screenshotZoomUrl, setScreenshotZoomUrl] = useState<string | null>(null);
  const [loadingHistoryScreenshotId, setLoadingHistoryScreenshotId] = useState<string | null>(null);
  const [verifyScreenshotUrl, setVerifyScreenshotUrl] = useState<string | null>(null);

  // Verification dialog state
  const [verifyingPayment, setVerifyingPayment] = useState<BookingPayment | null>(null);
  const [verifyNotes, setVerifyNotes] = useState("");
  const [verifyingSaving, setVerifyingSaving] = useState(false);

  // Cancel a reported payment: who is asking, and the reason being typed.
  const [me, setMe] = useState<{ id: string | null; role: string | null }>({ id: null, role: null });
  const [cancellingPayment, setCancellingPayment] = useState<BookingPayment | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelSaving, setCancelSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    fetch("/api/me")
      .then((r) => r.json())
      .then((j: { id?: string | null; role?: string | null }) => setMe({ id: j.id ?? null, role: j.role ?? null }))
      .catch(() => { /* cancel just stays hidden */ });
  }, [open]);

  const handleCancel = async () => {
    if (!cancellingPayment) return;
    setCancelSaving(true);
    try {
      const res = await fetch(`/api/booking-payments/${cancellingPayment.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: cancelReason }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error || "Could not cancel the payment");
        return;
      }
      toast.success("Payment cancelled");
      setCancellingPayment(null);
      setCancelReason("");
      await fetchPayments();
      // Not onSuccess: that sends the customer a booking confirmation email.
      onPaymentsChanged?.();
    } finally {
      setCancelSaving(false);
    }
  };

  const fetchPayments = useCallback(async () => {
    if (!bookingId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/booking-payments?booking_id=${bookingId}`);
      if (res.ok) {
        const json = await res.json();
        const all: BookingPayment[] = json.data || [];
        setPayments(payerOnly ? all.filter((p) => (p.payer ?? "customer") === payerOnly) : all);
      }
    } catch { /* ignore */ }
    setLoading(false);
  }, [bookingId, payerOnly]);

  useEffect(() => {
    if (open) {
      fetchPayments();
    }
  }, [open, fetchPayments]);

  // Fetch signed URL for QR code image
  useEffect(() => {
    if (!open || !upiQrCodePath) {
      setQrCodeUrl(null);
      return;
    }
    const fetchQrUrl = async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.storage
          .from("crm-documents")
          .createSignedUrl(upiQrCodePath, 3600); // 1 hour validity
        if (data?.signedUrl) {
          setQrCodeUrl(data.signedUrl);
        }
      } catch {
        console.error("Failed to load QR code image");
      }
    };
    fetchQrUrl();
  }, [open, upiQrCodePath]);

  // Fetch signed URL for the payment-proof screenshot shown in the verify dialog
  useEffect(() => {
    if (!verifyingPayment?.screenshot_path) {
      setVerifyScreenshotUrl(null);
      return;
    }
    const path = verifyingPayment.screenshot_path;
    const fetchUrl = async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.storage
          .from("crm-documents")
          .createSignedUrl(path, 3600);
        if (data?.signedUrl) setVerifyScreenshotUrl(data.signedUrl);
      } catch {
        console.error("Failed to load payment screenshot");
      }
    };
    fetchUrl();
  }, [verifyingPayment]);

  const handleViewHistoryScreenshot = useCallback(async (paymentId: string, screenshotPath: string) => {
    setLoadingHistoryScreenshotId(paymentId);
    try {
      const supabase = createClient();
      const { data } = await supabase.storage
        .from("crm-documents")
        .createSignedUrl(screenshotPath, 3600);
      if (data?.signedUrl) setScreenshotZoomUrl(data.signedUrl);
    } finally {
      setLoadingHistoryScreenshotId(null);
    }
  }, []);

  const verifiedTotal = payments
    .filter((p) => p.status === "verified")
    .reduce((sum, p) => sum + Number(p.amount), 0);
  const pendingTotal = payments
    .filter((p) => p.status === "pending")
    .reduce((sum, p) => sum + Number(p.amount), 0);
  // Pending manual UPI is already claimed against the balance (the server
  // counts it too), so it is not left to collect. Razorpay pending is not.
  const pendingUpiTotal = payments
    .filter((p) => p.status === "pending" && p.payment_mode === "upi")
    .reduce((sum, p) => sum + Number(p.amount), 0);
  // An attendee's extras are small, so only paise are forgiven.
  const tolerance = payerOnly ? 0.5 : bookingPaymentTolerance(totalAmount);
  const balanceDue = Math.max(0, totalAmount - verifiedTotal);
  // What staff can still take now. Several collections are fine until this
  // is within tolerance of nothing.
  const collectable = Math.max(0, totalAmount - verifiedTotal - pendingUpiTotal);
  const canCollectMore = collectable > tolerance;
  // Balances are collected in whole rupees; legacy bookings can still carry paise.
  const rupees = (n: number) => formatCurrency(Math.round(n));
  const fullyVerified = balanceDue <= tolerance;

  // Default amount to what is left to collect, in whole rupees.
  useEffect(() => {
    if (open && collectable > 0) {
      setAmount(String(Math.round(collectable)));
    }
  }, [open, collectable]);

  const handleFileSelect = (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Please select an image file");
      return;
    }
    setScreenshotFile(file);
    const reader = new FileReader();
    reader.onload = (e) => setScreenshotPreview(e.target?.result as string);
    reader.readAsDataURL(file);
  };

  const handleSubmitPayment = async () => {
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) {
      toast.error("Please enter a valid amount");
      return;
    }
    if (amt > collectable + tolerance) {
      toast.error(
        pendingUpiTotal > 0
          ? `Only ${rupees(collectable)} is left to collect — ${rupees(pendingUpiTotal)} is already reported and waiting for accounts`
          : `Amount exceeds balance due (${rupees(collectable)})`,
      );
      return;
    }

    // For UPI ("manual QR collected at the counter"), the staff must give
    // proof: a photo of the customer's confirmation, the UPI reference, or
    // both. A photo is the attestation — we then create the payment with verify_on_create so it
    // lands in the verified state and the booking can move to checked-in
    // without a separate verification step.
    if (paymentMode === "upi" && !screenshotFile && !paymentReference.trim()) {
      toast.error("Enter the UPI reference or attach a photo of the confirmation");
      return;
    }

    setSaving(true);
    try {
      // Create payment record. For UPI with screenshot, send verify_on_create
      // so the API marks it verified (and the booking moves to fully paid if
      // the amount covers the balance).
      const res = await fetch("/api/booking-payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          booking_id: bookingId,
          amount: amt,
          payment_mode: paymentMode,
          payment_reference: paymentReference.trim() || undefined,
          verify_on_create: paymentMode === "upi" && !!screenshotFile,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to record payment");
        setSaving(false);
        return;
      }

      const paymentId = json.data?.id;

      // Upload screenshot if UPI — normalize client-side before send.
      if (paymentMode === "upi" && screenshotFile && paymentId) {
        try {
          const processed = await prepareUpload(screenshotFile);
          if (processed) {
            const formData = new FormData();
            formData.append("file", processed);
            await fetch(`/api/booking-payments/${paymentId}/screenshot`, {
              method: "POST",
              body: formData,
            });
          }
        } catch (e) {
          if (e instanceof UploadTooLargeError) {
            toast.error(e.message);
          } else {
            toast.error(e instanceof Error ? e.message : "Screenshot upload failed");
          }
        }
      }

      const modeLabel = BOOKING_PAYMENT_MODE_LABELS[paymentMode] || paymentMode;
      if (paymentMode === "cash" || paymentMode === "card" || paymentMode === "upi") {
        toast.success(`${modeLabel} payment of ${formatCurrency(amt)} recorded`);
      } else {
        toast.success(`${modeLabel} payment submitted — pending verification`);
      }

      // Reset form
      setPaymentReference("");
      setScreenshotFile(null);
      setScreenshotPreview(null);

      // Refresh
      await fetchPayments();

      // Check if now fully paid — UPI with screenshot is auto-verified now,
      // so include it in the optimistic total.
      const wasVerified = paymentMode === "cash" || paymentMode === "card" ||
        (paymentMode === "upi" && !!screenshotFile);
      // A reference-only UPI payment stays pending for accounts, but the server
      // lets the guest check in on it, so close the dialog the same way.
      const hasProof = paymentMode === "upi" && (!!screenshotFile || !!paymentReference.trim());
      const newVerified = verifiedTotal + (wasVerified || hasProof ? amt : 0);
      if (newVerified >= totalAmount - tolerance) {
        onSuccess();
        onOpenChange(false);
      }
    } catch {
      toast.error("Failed to record payment");
    } finally {
      setSaving(false);
    }
  };

  const handleVerify = async (paymentId: string, action: "verified" | "rejected") => {
    setVerifyingSaving(true);
    try {
      const res = await fetch(`/api/booking-payments/${paymentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: action,
          verification_notes: verifyNotes.trim() || undefined,
        }),
      });

      if (res.ok) {
        toast.success(action === "verified" ? "Payment verified" : "Payment rejected");
        setVerifyingPayment(null);
        setVerifyNotes("");
        await fetchPayments();
        // If verified and now fully paid, close
        if (action === "verified") {
          const payment = payments.find((p) => p.id === paymentId);
          if (payment) {
            const newVerified = verifiedTotal + Number(payment.amount);
            if (newVerified >= totalAmount - tolerance) {
              onSuccess();
              onOpenChange(false);
            }
          }
        }
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error || "Failed to update payment");
      }
    } catch {
      toast.error("Failed to update payment");
    } finally {
      setVerifyingSaving(false);
    }
  };


  const upiPayLink = upiId && amount
    ? `upi://pay?pa=${encodeURIComponent(upiId)}&am=${amount}&cu=INR&tn=${encodeURIComponent(bookingReference ? `TWV-${bookingReference}` : "Booking Payment")}`
    : "";

  return (
    <>

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[560px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Collect Payment</DialogTitle>
          </DialogHeader>

          {/* Summary Bar */}
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-md bg-muted/50 p-2.5">
              <p className="text-xs text-muted-foreground flex items-center justify-center gap-1">Total <InfoTooltip text="Full amount due for this booking" /></p>
              <p className="text-lg font-bold">{rupees(totalAmount)}</p>
            </div>
            <div className="rounded-md bg-green-50 p-2.5">
              <p className="text-xs text-green-600 flex items-center justify-center gap-1">Paid <InfoTooltip text="Amount verified and collected from the customer" /></p>
              <p className="text-lg font-bold text-green-700">{rupees(verifiedTotal)}</p>
            </div>
            <div className={`rounded-md p-2.5 ${balanceDue > 0 ? "bg-amber-50" : "bg-green-50"}`}>
              <p className={`text-xs flex items-center justify-center gap-1 ${balanceDue > 0 ? "text-amber-600" : "text-green-600"}`}>
                {balanceDue > 0 ? "Balance Due" : "Fully Paid"} <InfoTooltip text="Remaining amount to collect. Auto-closes when fully paid." />
              </p>
              <p className={`text-lg font-bold ${balanceDue > 0 ? "text-amber-700" : "text-green-700"}`}>
                {rupees(balanceDue)}
              </p>
            </div>
          </div>

          {pendingTotal > 0 && (
            <p className="text-xs text-amber-600 text-center">
              + {rupees(pendingTotal)} pending verification
            </p>
          )}

          {/* Payment History */}
          {payments.length > 0 && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">Payment History</Label>
              <div className="border rounded-md divide-y max-h-40 overflow-y-auto">
                {payments.map((p) => (
                  <div key={p.id} className="px-3 py-2 text-sm">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{formatCurrency(p.amount)}</span>
                      <span className="text-xs text-muted-foreground">
                        {BOOKING_PAYMENT_MODE_LABELS[p.payment_mode] || p.payment_mode}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" className={`text-[10px] ${BOOKING_PAYMENT_RECORD_STATUS_COLORS[p.status]}`}>
                        {isCancelledPayment(p) ? "Cancelled" : BOOKING_PAYMENT_RECORD_STATUS_LABELS[p.status]}
                      </Badge>
                      {p.screenshot_path && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 text-xs px-2"
                          disabled={loadingHistoryScreenshotId === p.id}
                          onClick={() => handleViewHistoryScreenshot(p.id, p.screenshot_path!)}
                        >
                          {loadingHistoryScreenshotId === p.id ? (
                            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                          ) : (
                            <ImageIcon className="mr-1 h-3 w-3" />
                          )}
                          View
                        </Button>
                      )}
                      {p.status === "pending" && p.payment_mode === "upi" && (me.role === "admin" || me.role === "accounts") && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 text-xs px-2"
                          onClick={() => { setVerifyingPayment(p); setVerifyNotes(""); }}
                        >
                          <Eye className="mr-1 h-3 w-3" />Mark as paid
                        </Button>
                      )}
                      {canCancelReportedPayment(p, me) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 text-xs px-2 text-red-600 hover:text-red-700"
                          onClick={() => { setCancellingPayment(p); setCancelReason(""); }}
                        >
                          <XCircle className="mr-1 h-3 w-3" />Cancel
                        </Button>
                      )}
                    </div>
                  </div>
                  {/* Who cancelled / why it was rejected */}
                  {p.status === "rejected" && p.verification_notes && (
                    <p className="mt-1 text-xs text-muted-foreground">{p.verification_notes}</p>
                  )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {loading && (
            <div className="flex justify-center py-4">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          )}

          {/* Add Payment Form */}
          {canCollectMore && (
            <>
              <Separator />

              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Amount</Label>
                  <Input
                    type="number"
                    step="1"
                    min="1"
                    max={Math.round(collectable + tolerance)}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder={`Max ${rupees(collectable)}`}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Payment Method</Label>
                  <Tabs value={paymentMode} onValueChange={setPaymentMode}>
                    {/* "Send Link" (Razorpay) is intentionally removed — the
                        gateway has disabled UPI on our account, so the link
                        flow no longer reliably collects. UPI is now a fully
                        manual flow: the customer scans the static QR, and
                        the staff uploads the customer's confirmation
                        screenshot as proof for finance + GST invoicing. */}
                    <TabsList className="grid w-full grid-cols-2">
                      <TabsTrigger value="upi" className="text-xs gap-1">
                        <Smartphone className="h-3.5 w-3.5" />UPI (Manual)
                      </TabsTrigger>
                      <TabsTrigger value="card" className="text-xs gap-1">
                        <CreditCard className="h-3.5 w-3.5" />Card
                      </TabsTrigger>
                    </TabsList>

                    {/* UPI */}
                    <TabsContent value="upi" className="mt-3 space-y-4">
                      {/* QR Code — click to enlarge */}
                      {upiQrCodePath && (
                        <div className="flex flex-col items-center">
                          <div
                            className="relative border-2 border-muted rounded-xl p-3 bg-white shadow-sm cursor-pointer group hover:border-primary/40 transition-colors"
                            onClick={() => qrCodeUrl && setQrZoomed(true)}
                          >
                            {qrCodeUrl ? (
                              <>
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={qrCodeUrl}
                                  alt="UPI QR Code"
                                  className="w-48 h-48 object-contain"
                                />
                                <div className="absolute inset-0 rounded-xl bg-black/0 group-hover:bg-black/5 transition-colors flex items-center justify-center">
                                  <div className="opacity-0 group-hover:opacity-100 transition-opacity bg-black/60 text-white text-xs px-2.5 py-1 rounded-full flex items-center gap-1">
                                    <Maximize2 className="h-3 w-3" />
                                    Tap to enlarge
                                  </div>
                                </div>
                              </>
                            ) : (
                              <div className="w-48 h-48 flex items-center justify-center">
                                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                              </div>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground mt-2">Scan to pay {formatCurrency(parseFloat(amount) || 0)}</p>
                          {bookingReference && (
                            <div className="mt-2 rounded-md bg-amber-50 border border-amber-200 px-3 py-1.5 text-center">
                              <p className="text-[10px] uppercase tracking-wider text-amber-600 font-medium">Payment Reference</p>
                              <p className="text-sm font-bold text-amber-800 font-mono">TWV-{bookingReference}</p>
                              <p className="text-[10px] text-amber-600 mt-0.5">Add this as a remark when paying</p>
                            </div>
                          )}
                        </div>
                      )}

                      {/* UPI ID + Pay link */}
                      {upiId && (
                        <div className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2.5">
                          <div className="min-w-0">
                            <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">UPI ID</p>
                            <code className="text-sm font-mono block truncate">{upiId}</code>
                          </div>
                          {upiPayLink && (
                            <a
                              href={upiPayLink}
                              className="shrink-0 ml-3 text-xs font-medium text-primary hover:underline"
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Open UPI App →
                            </a>
                          )}
                        </div>
                      )}

                      {/* Payment reference */}
                      <div className="space-y-1.5">
                        <Label className="text-xs">UPI Transaction Reference</Label>
                        <Input
                          value={paymentReference}
                          onChange={(e) => setPaymentReference(e.target.value)}
                          placeholder="UPI Ref / UTR Number"
                        />
                      </div>

                      {/* Screenshot upload — REQUIRED for manual UPI.
                          The upload IS the proof of payment for finance:
                          it doubles as the source document for GST
                          invoicing and bank-reconciliation against the
                          merchant UPI account. Once uploaded, the booking
                          is auto-marked paid so check-in can proceed. */}
                      <div className="space-y-1.5">
                        <Label className="text-xs flex items-center gap-1">
                          Payment confirmation photo
                        </Label>
                        <p className="text-[11px] text-muted-foreground -mt-1">
                          Enter the UPI reference above, attach a photo of the customer&apos;s UPI success screen, or both. A photo is marked paid straight away; a reference alone is checked by accounts.
                        </p>
                        {screenshotPreview ? (
                          <div className="relative border rounded-md p-2">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={screenshotPreview}
                              alt="Payment screenshot"
                              className="max-h-40 mx-auto rounded"
                            />
                            <Button
                              variant="ghost"
                              size="sm"
                              className="absolute top-1 right-1 h-7 text-xs"
                              onClick={() => {
                                setScreenshotFile(null);
                                setScreenshotPreview(null);
                              }}
                            >
                              <XCircle className="h-3.5 w-3.5 mr-1" />Remove
                            </Button>
                          </div>
                        ) : (
                          <>
                          {hasTouchCamera && (
                            <Button
                              type="button"
                              variant="outline"
                              className="w-full"
                              onClick={() => cameraInputRef.current?.click()}
                            >
                              <Camera className="h-4 w-4 mr-2" />Take photo of customer&apos;s phone
                            </Button>
                          )}
                          <div
                            className="border-2 border-dashed rounded-lg p-3 text-center cursor-pointer hover:border-primary/50 transition-colors"
                            onClick={() => fileInputRef.current?.click()}
                            onDrop={(e) => {
                              e.preventDefault();
                              const file = e.dataTransfer.files[0];
                              if (file) handleFileSelect(file);
                            }}
                            onDragOver={(e) => e.preventDefault()}
                          >
                            <Upload className="h-5 w-5 mx-auto text-muted-foreground mb-1" />
                            <p className="text-xs text-muted-foreground">Click or drag payment screenshot</p>
                          </div>
                          </>
                        )}
                        <input
                          ref={cameraInputRef}
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleFileSelect(file);
                            e.target.value = "";
                          }}
                        />
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleFileSelect(file);
                            e.target.value = "";
                          }}
                        />
                        <p className="text-[11px] text-muted-foreground">
                          The screenshot is attested at the counter and stored on the booking — operations & finance can pull it later for audit.
                        </p>
                      </div>
                    </TabsContent>

                    {/* Card */}
                    <TabsContent value="card" className="mt-3 space-y-3">
                      <div className="space-y-2">
                        <Label>Transaction Reference</Label>
                        <Input
                          value={paymentReference}
                          onChange={(e) => setPaymentReference(e.target.value)}
                          placeholder="Card terminal transaction ID"
                        />
                      </div>
                    </TabsContent>

                    {/* "Send Link" tab removed — gateway disabled UPI on
                        our account, so the Razorpay link flow is unreliable.
                        Card-terminal payments are recorded under the Card
                        tab; UPI is collected manually via QR + screenshot. */}
                  </Tabs>
                </div>

                <Button
                  className="w-full"
                  onClick={handleSubmitPayment}
                  disabled={saving || !amount || parseFloat(amount) <= 0 || (paymentMode === "upi" && !screenshotFile && !paymentReference.trim())}
                >
                  {saving ? (
                    <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Processing...</>
                  ) : paymentMode === "cash" ? (
                    `Record Cash Payment — ${formatCurrency(parseFloat(amount) || 0)}`
                  ) : paymentMode === "upi" ? (
                    screenshotFile
                      ? `Confirm UPI Payment — ${formatCurrency(parseFloat(amount) || 0)}`
                      : paymentReference.trim()
                        ? `Record UPI Payment — ${formatCurrency(parseFloat(amount) || 0)}`
                        : "Add reference or photo"
                  ) : (
                    `Record Card Payment — ${formatCurrency(parseFloat(amount) || 0)}`
                  )}
                </Button>
              </div>
            </>
          )}

          {!canCollectMore && !fullyVerified && !loading && (
            <div className="text-center py-4">
              <p className="text-sm font-medium text-amber-700">Everything is reported</p>
              <p className="text-xs text-muted-foreground mt-1">
                {rupees(pendingUpiTotal)} is waiting for accounts to verify it. Nothing more to collect.
              </p>
            </div>
          )}

          {fullyVerified && !loading && (
            <div className="text-center py-4">
              <CheckCircle className="h-8 w-8 text-green-500 mx-auto mb-2" />
              <p className="text-sm font-medium text-green-700">Payment Complete</p>
              <p className="text-xs text-muted-foreground mt-1">All payments have been collected and verified.</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => { onSuccess(); onOpenChange(false); }}
              >
                Done
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* QR Code Lightbox */}
      {qrZoomed && qrCodeUrl && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 flex flex-col items-center justify-center p-6 cursor-pointer"
          onClick={() => setQrZoomed(false)}
        >
          <button
            className="absolute top-4 right-4 text-white/80 hover:text-white transition-colors"
            onClick={() => setQrZoomed(false)}
          >
            <X className="h-8 w-8" />
          </button>
          <div className="bg-white rounded-2xl p-5 shadow-2xl max-w-[90vw] max-h-[80vh]" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrCodeUrl}
              alt="UPI QR Code"
              className="w-[75vmin] h-[75vmin] max-w-[400px] max-h-[400px] object-contain"
            />
          </div>
          <p className="text-white/70 text-sm mt-4">Scan to pay {formatCurrency(parseFloat(amount) || 0)}</p>
          {bookingReference && (
            <p className="text-amber-300 text-sm font-mono font-bold mt-1">Ref: TWV-{bookingReference}</p>
          )}
          <p className="text-white/40 text-xs mt-1">Tap anywhere to close</p>
        </div>
      )}

      {/* Cancel reported payment */}
      {cancellingPayment && (
        <Dialog open={!!cancellingPayment} onOpenChange={() => setCancellingPayment(null)}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle>Cancel reported payment</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Withdraws the {formatCurrency(cancellingPayment.amount)} UPI payment that is waiting for accounts. It
                comes off the booking and the To verify list. This can&apos;t be done once accounts have verified it.
              </p>
              <div className="space-y-2">
                <Label>Reason</Label>
                <Input
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="e.g. entered twice, wrong booking"
                />
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setCancellingPayment(null)} disabled={cancelSaving}>
                  Keep it
                </Button>
                <Button
                  variant="destructive"
                  className="flex-1"
                  onClick={handleCancel}
                  disabled={cancelSaving || cancelReason.trim().length < 3}
                >
                  {cancelSaving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <XCircle className="mr-1 h-4 w-4" />}
                  Cancel payment
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Verification Sub-Dialog */}
      {verifyingPayment && (
        <Dialog open={!!verifyingPayment} onOpenChange={() => setVerifyingPayment(null)}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle>Verify UPI Payment</DialogTitle>
            </DialogHeader>

            <div className="space-y-4">
              <div className="rounded-md bg-muted/50 p-3">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Amount</span>
                  <span className="font-bold">{formatCurrency(verifyingPayment.amount)}</span>
                </div>
                {verifyingPayment.payment_reference && (
                  <div className="flex justify-between text-sm mt-1">
                    <span className="text-muted-foreground">Reference</span>
                    <span className="font-mono text-xs">{verifyingPayment.payment_reference}</span>
                  </div>
                )}
              </div>

              {verifyingPayment.screenshot_path ? (
                verifyScreenshotUrl ? (
                  <button
                    type="button"
                    className="block w-full rounded-md border overflow-hidden hover:opacity-90 transition-opacity"
                    onClick={() => setScreenshotZoomUrl(verifyScreenshotUrl)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={verifyScreenshotUrl}
                      alt="Customer's UPI payment confirmation screenshot"
                      className="w-full max-h-64 object-contain bg-muted/30"
                    />
                    <span className="flex items-center justify-center gap-1 text-[11px] text-muted-foreground py-1">
                      <Maximize2 className="h-3 w-3" />Tap to zoom
                    </span>
                  </button>
                ) : (
                  <div className="flex justify-center py-4">
                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                  </div>
                )
              ) : (
                <div className="text-center text-sm text-amber-600">
                  No screenshot uploaded for this payment
                </div>
              )}

              <div className="space-y-2">
                <Label>Verification Notes</Label>
                <Input
                  value={verifyNotes}
                  onChange={(e) => setVerifyNotes(e.target.value)}
                  placeholder="Optional — reason for rejection, amount mismatch details..."
                />
              </div>

              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  className="flex-1"
                  onClick={() => handleVerify(verifyingPayment.id, "rejected")}
                  disabled={verifyingSaving}
                >
                  <XCircle className="mr-1 h-4 w-4" />Reject
                </Button>
                <Button
                  className="flex-1 bg-green-600 hover:bg-green-700"
                  onClick={() => handleVerify(verifyingPayment.id, "verified")}
                  disabled={verifyingSaving}
                >
                  {verifyingSaving ? (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle className="mr-1 h-4 w-4" />
                  )}
                  Verify
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Payment screenshot lightbox — shared by Payment History "View" and the verify thumbnail */}
      {screenshotZoomUrl && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 flex flex-col items-center justify-center p-6 cursor-pointer"
          onClick={() => setScreenshotZoomUrl(null)}
        >
          <button
            className="absolute top-4 right-4 text-white/80 hover:text-white transition-colors"
            onClick={() => setScreenshotZoomUrl(null)}
          >
            <X className="h-8 w-8" />
          </button>
          <div className="bg-white rounded-2xl p-3 shadow-2xl max-w-[90vw] max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={screenshotZoomUrl}
              alt="UPI payment confirmation screenshot"
              className="max-w-[85vw] max-h-[80vh] object-contain rounded"
            />
          </div>
          <p className="text-white/40 text-xs mt-3">Tap anywhere to close</p>
        </div>
      )}
    </>
  );
}

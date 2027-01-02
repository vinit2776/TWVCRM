/**
 * Messaging utility — WhatsApp + SMS via MSG91 (CPaaS).
 *
 * MSG91 acts as a WhatsApp BSP (no Facebook account required from your side).
 * SMS is sent as a fallback when WhatsApp delivery fails.
 *
 * Required env vars (add to Vercel + .env.local):
 *   MSG91_AUTH_KEY          — API key (MSG91 dashboard → Settings → API Keys)
 *   MSG91_WHATSAPP_SENDER   — 10-digit WhatsApp sender number registered in MSG91
 *   MSG91_SMS_SENDER_ID     — 6-char DLT-approved sender ID (e.g., TWVCRM)
 *   MSG91_SMS_FLOW_BOOKING  — Flow ID for booking confirmation SMS template
 *   MSG91_SMS_FLOW_BILLING  — Flow ID for billing statement ready SMS template
 *   MSG91_SMS_FLOW_REMINDER — Flow ID for payment reminder SMS template
 *   MSG91_WEBHOOK_TOKEN     — Secret for webhook verification
 *
 * MSG91 Setup:
 *   1. Sign up at msg91.com
 *   2. WhatsApp section → connect WhatsApp Business number → create 4 templates (Utility)
 *   3. SMS section → register sender ID with DLT → create flows → copy flow IDs
 *   4. Settings → API Keys → generate auth key
 *   5. Add webhook: https://<domain>/api/webhooks/whatsapp
 *
 * Templates to create in MSG91 dashboard (all Utility category):
 *   booking_confirmation   — "Hi {{1}}, your booking {{2}} is confirmed for {{3}}. – TWV"
 *   billing_statement_ready — "Hi {{1}}, your billing statement {{2}} for {{3}} is ready. – TWV"
 *   payment_reminder       — "Reminder: Invoice {{1}} for {{2}} is due on {{3}}. – TWV"
 *   internal_new_lead      — "New lead: {{1}} ({{2}}). Source: {{3}}. Open CRM to follow up."
 *   access_denied          — "Hi {{1}}, your access at {{2}} was denied at {{4}} (Reason: {{3}}). Please contact us if you need help. – The Work Villa"
 */

import { createAdminClient } from "@/lib/supabase/server";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Reads an env var and strips surrounding whitespace.
 *
 * Vercel stores whatever was pasted into the dashboard, newline included.
 * A trailing "\n" on MSG91_WHATSAPP_SENDER made every outbound WhatsApp call
 * fail with "WhatsApp not integrated: 917200001638\n" because the integrated
 * number is matched as an exact string on MSG91's side. Trim on read so a
 * stray newline can never take the channel down again.
 */
function envStr(name: string): string | undefined {
  const raw = process.env[name];
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

const AUTH_KEY      = envStr("MSG91_AUTH_KEY");
const WA_SENDER     = envStr("MSG91_WHATSAPP_SENDER");

// SMS is disabled until DLT sender ID is approved on TRAI portal.
// Set MSG91_SMS_ENABLED=true in Vercel env vars to re-enable.
const SMS_ENABLED   = envStr("MSG91_SMS_ENABLED") === "true";

const WA_API_URL    = "https://control.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/";
const SMS_API_URL   = "https://control.msg91.com/api/v5/flow/";

// SMS flow IDs — must match MSG91_SMS_DLT_FLOW_* env vars set in Vercel
// Only used when SMS_ENABLED is true.
const SMS_FLOWS = {
  booking:  SMS_ENABLED ? envStr("MSG91_SMS_DLT_FLOW_BOOKING")          : undefined,
  billing:  undefined as string | undefined, // no billing-specific DLT SMS flow
  reminder: SMS_ENABLED ? envStr("MSG91_SMS_DLT_FLOW_PAYMENT_REMINDER") : undefined,
};

// ---------------------------------------------------------------------------
// DLT SMS Configuration (Jio TrueConnect)
// ---------------------------------------------------------------------------

const DLT_PE_ID     = "1201177261686683603";
const DLT_SENDER    = envStr("MSG91_SMS_SENDER_ID") || "TWVLLA";

/**
 * DLT-registered template IDs (Jio TrueConnect).
 * The message body MUST match the registered template exactly —
 * only {#var#} portions are replaced. Even an extra space causes rejection.
 */
const DLT_TEMPLATES = {
  otp:              { id: "1207177381203939088", vars: 1 },
  booking:          { id: "1207177381893627534", vars: 2 },
  contract_welcome: { id: "1207177381491417204", vars: 2 },
  contract_renewal: { id: "1207177381386366257", vars: 2 },
  payment_reminder: { id: "1207177381025319964", vars: 2 },
  payment_followup: { id: "1207177381424325525", vars: 2 },
  /**
   * Template to register in MSG91 (TRAI DLT approval required):
   * Name: TWV_Access_PIN
   * Body (exact): "Dear {#var#}, your door access PIN for booking {#var#} at The Work Villa is {#var#}. Valid for your booking slot only. -Sree Design Infrastructure"
   * Variables: 3 (guest name, booking ref, PIN)
   *
   * Status: MSG91 flow ID set (6a117c270836a9277c0968a2). Awaiting TRAI DLT
   * template approval — once approved, MSG91 activates the flow automatically.
   * No code change needed when it's approved.
   *
   * The empty `id` below does NOT disable the send — see the note in
   * sendDltSms() about why guarding on it silently broke PIN delivery. Fill it
   * in for traceability once TRAI issues the ID.
   */
  access_pin:       { id: "", vars: 3 }, // TRAI DLT template ID — to be filled once TRAI approves
} as const;

type DltTemplateKey = keyof typeof DLT_TEMPLATES;

// ---------------------------------------------------------------------------
// Phone normalisation
// ---------------------------------------------------------------------------

/**
 * Normalises a phone number to E.164 digits (no leading +).
 * Examples: "9876543210" → "919876543210", "+91 98765 43210" → "919876543210"
 */
function normalisePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  return digits;
}

// ---------------------------------------------------------------------------
// Template parameter sanitisation
// ---------------------------------------------------------------------------

/**
 * Meta forbids newlines, tabs and runs of four or more spaces inside template
 * body values. MSG91 surfaces that as HTTP 400 "next line(\n) is not supported
 * for body value" and the whole send fails.
 *
 * This bit facility ticket nudges: the link is built from NEXT_PUBLIC_APP_URL,
 * which is stored in Vercel with a trailing newline, so the URL arrived as
 * "https://twv-crm.vercel.app\n/facility/issues/...". The same hazard applies to
 * anything a user typed — facility_ticket_assigned passes the issue description
 * straight through, and a two-line description would fail the same way.
 *
 * URLs have whitespace stripped rather than collapsed: turning the newline into
 * a space would produce "https://twv-crm.vercel.app /facility/issues/..." — a
 * send that succeeds but delivers a link nobody can click. Everything else
 * collapses to single spaces, which keeps prose readable.
 *
 * This is a backstop, not the cure. The real fix for the case above is the
 * trailing newline on NEXT_PUBLIC_APP_URL in Vercel.
 */
function sanitiseParam(value: string): string {
  const s = String(value ?? "").trim();
  if (/^https?:\/\//i.test(s)) return s.replace(/\s+/g, "");
  return s.replace(/\s+/g, " ");
}

// ---------------------------------------------------------------------------
// Duplicate suppression
// ---------------------------------------------------------------------------

/** Matches MSG91's own "same request twice within 10 seconds" dedup window. */
const DEDUP_WINDOW_MS = 10_000;

const recentSends = new Map<string, number>();

/**
 * True when this exact message was already sent within DEDUP_WINDOW_MS.
 *
 * In-process only, which is enough for the case it exists to catch: a single
 * cron invocation looping over two passes inside one function instance. It is
 * deliberately not a distributed lock — the per-statement reminder_count and
 * last_reminder_sent_at gates remain the real idempotency mechanism.
 */
function isDuplicateSend(key: string): boolean {
  const now = Date.now();
  for (const [k, at] of recentSends) {
    if (now - at > DEDUP_WINDOW_MS) recentSends.delete(k);
  }
  const seenAt = recentSends.get(key);
  if (seenAt !== undefined && now - seenAt <= DEDUP_WINDOW_MS) return true;
  recentSends.set(key, now);
  return false;
}

// ---------------------------------------------------------------------------
// DB logging helper
// ---------------------------------------------------------------------------

async function logMessage(opts: {
  waMessageId?: string | null;
  channel: "whatsapp" | "sms";
  direction: "outbound" | "inbound";
  toNumber?: string;
  fromNumber?: string;
  templateName?: string;
  messageBody?: string;
  status: "sent" | "delivered" | "read" | "failed";
  entityType?: string;
  entityId?: string;
  errorMessage?: string;
}) {
  try {
    const supabase = await createAdminClient();
    await supabase.from("whatsapp_messages").insert({
      wa_message_id:  opts.waMessageId  ?? null,
      channel:        opts.channel,
      direction:      opts.direction,
      to_number:      opts.toNumber     ?? null,
      from_number:    opts.fromNumber   ?? null,
      template_name:  opts.templateName ?? null,
      message_body:   opts.messageBody  ?? null,
      status:         opts.status,
      entity_type:    opts.entityType   ?? null,
      entity_id:      opts.entityId     ?? null,
      error_message:  opts.errorMessage ?? null,
    });
  } catch (err) {
    console.error("[messaging] DB log failed:", err);
  }
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface SendTemplateOptions {
  /** Recipient phone — any format, auto-normalised to E.164 */
  to: string;
  /** Approved template name as registered in MSG91 */
  template: string;
  /** Body variable values in order: ["Vinit", "BK-001", "5 March"] */
  params?: string[];
  /** 'lead' | 'booking' | 'billing_statement' */
  entityType?: string;
  entityId?: string;
}

export interface SendDocumentOptions {
  /** Recipient phone — any format, auto-normalised to E.164 */
  to: string;
  /**
   * Approved MSG91 template name. The template must have been created with a
   * "Document" header type in the Meta Business Manager / MSG91 dashboard.
   *
   * Templates needed (create in MSG91 → WhatsApp → Templates):
   *   proposal_send_doc        — Header: Document | Body: "Hi {{1}}, please find the proposal {{2}} from The Work Villa."
   *   booking_confirmation_doc — Header: Document | Body: "Hi {{1}}, your proposal {{2}} has been accepted. Please pay the security deposit of Rs.{{3}} here: {{4}} to confirm your booking."
   *   gst_invoice_doc          — Header: Document | Body: "Hi {{1}}, invoice {{2}} of Rs.{{3}} from The Work Villa is attached. Click to pay: {{4}}. Thank you!"
   *   gst_invoice_copy_doc     — Header: Document | Body: "Hi {{1}}, your GST tax invoice {{2}} for Rs.{{3}} from The Work Villa is attached for your records. Thank you!"
   */
  template: string;
  /** Public URL of the PDF document that MSG91/WhatsApp will fetch and deliver */
  documentUrl: string;
  /** Filename shown to the recipient (e.g. "TWV-2025-001.pdf") */
  documentFilename: string;
  /** Body variable values in order — maps to body_1, body_2, ... */
  params?: string[];
  /**
   * Named body params for templates that use named variables (e.g. {{customer_name}}).
   * Key must match the MSG91 component key exactly (e.g. "body_customer_name").
   * Takes precedence over `params` when provided.
   */
  namedParams?: Record<string, string>;
  entityType?: string;
  entityId?: string;
}

/**
 * What a GST invoice document message is about.
 *
 * The union is closed on purpose: the delivery webhook resolves the customer's
 * lead by branching on entity_type, so a value it doesn't handle silently
 * loses the lead attribution rather than failing loudly. Adding a member here
 * means adding a branch in src/app/api/webhooks/whatsapp/route.ts.
 */
export type InvoiceDocumentEntity =
  | { type: "billing_statement"; id: string }
  | { type: "proposal"; id: string }
  | { type: "invoice"; id: string }
  | { type: "contract_payment"; id: string }
  | { type: "case"; id: string };

export interface SendResult {
  success: boolean;
  requestId?: string;
  error?: string;
  channel: "whatsapp" | "sms";
}

/** What reminder history keeps about a phone send: the channel that really carried it, and its message id. */
export function phoneSendRecord(r: SendResult | null | undefined): { channel: "whatsapp" | "sms"; provider_message_id: string | null } {
  return r?.success
    ? { channel: r.channel, provider_message_id: r.requestId ?? null }
    : { channel: "whatsapp", provider_message_id: null };
}

// ---------------------------------------------------------------------------
// WhatsApp via MSG91
// ---------------------------------------------------------------------------

export async function sendWhatsApp(options: SendTemplateOptions): Promise<SendResult> {
  const { to, template, params = [], entityType, entityId } = options;

  if (!AUTH_KEY || !WA_SENDER) {
    console.warn("[messaging] MSG91_AUTH_KEY or MSG91_WHATSAPP_SENDER not set — WhatsApp disabled.");
    return { success: false, error: "WhatsApp not configured", channel: "whatsapp" };
  }

  const toNumber = normalisePhone(to);

  // Build MSG91 component map: body_1, body_2, ...
  const components: Record<string, { type: string; value: string }> = {};
  params.forEach((value, i) => {
    components[`body_${i + 1}`] = { type: "text", value: sanitiseParam(value) };
  });

  const payload = {
    integrated_number: WA_SENDER,
    content_type: "template",
    payload: {
      type: "template",
      template: {
        name: template,
        language: { code: "en", policy: "deterministic" },
        to_and_components: [{ to: [toNumber], components }],
      },
      messaging_product: "whatsapp",
    },
  };

  let result: SendResult = { success: false, error: "Unknown error", channel: "whatsapp" };

  try {
    const res = await fetch(WA_API_URL, {
      method: "POST",
      headers: {
        authkey: AUTH_KEY,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    const json = await res.json() as Record<string, unknown>;

    if (json.hasError === false || json.status === "success") {
      result = { success: true, requestId: json.request_id as string, channel: "whatsapp" };
    } else {
      // Prefix the HTTP status — MSG91 returns 200 for template/param errors but
      // 4xx for auth and integrated-number problems, and the two need different fixes.
      result = { success: false, error: `HTTP ${res.status}: ${JSON.stringify(json.errors ?? json)}`, channel: "whatsapp" };
    }
  } catch (err) {
    console.error("[messaging] WhatsApp network error:", err);
    result = { success: false, error: String(err), channel: "whatsapp" };
  }

  await logMessage({
    waMessageId:  result.requestId,
    channel:      "whatsapp",
    direction:    "outbound",
    toNumber,
    templateName: template,
    status:       result.success ? "sent" : "failed",
    entityType,
    entityId,
    errorMessage: result.error,
  });

  return result;
}

// ---------------------------------------------------------------------------
// WhatsApp document template via MSG91
// ---------------------------------------------------------------------------

/**
 * Sends a WhatsApp template message that has a Document header.
 * The template must be created in MSG91 with header_type = "document".
 *
 * MSG91 component map for document templates:
 *   "header" → { type: "document", document: { link, filename } }
 *   "body_N" → { type: "text", value }
 */
export async function sendWhatsAppDocument(options: SendDocumentOptions): Promise<SendResult> {
  const { to, template, documentUrl, documentFilename, params = [], namedParams, entityType, entityId } = options;

  if (!AUTH_KEY || !WA_SENDER) {
    console.warn("[messaging] MSG91_AUTH_KEY or MSG91_WHATSAPP_SENDER not set — WhatsApp disabled.");
    return { success: false, error: "WhatsApp not configured", channel: "whatsapp" };
  }

  const toNumber = normalisePhone(to);

  // MSG91 expects "header_1" as the document header component key,
  // with "value" for the URL and "filename" as a sibling field.
  // Body variables use either named keys (e.g. "body_customer_name") or
  // positional keys (e.g. "body_1") depending on how the template was created.
  const components: Record<string, unknown> = {
    header_1: {
      type: "document",
      value: documentUrl.trim(),
      filename: sanitiseParam(documentFilename),
    },
  };

  if (namedParams) {
    // Named variables — keys must match exactly what MSG91 shows in Template Code panel
    Object.entries(namedParams).forEach(([key, value]) => {
      components[key] = { type: "text", value: sanitiseParam(value) };
    });
  } else {
    // Positional variables — body_1, body_2, ...
    params.forEach((value, i) => {
      components[`body_${i + 1}`] = { type: "text", value: sanitiseParam(value) };
    });
  }

  const payload = {
    integrated_number: WA_SENDER,
    content_type: "template",
    payload: {
      type: "template",
      template: {
        name: template,
        language: { code: "en", policy: "deterministic" },
        to_and_components: [{ to: [toNumber], components }],
      },
      messaging_product: "whatsapp",
    },
  };

  let result: SendResult = { success: false, error: "Unknown error", channel: "whatsapp" };

  try {
    const res = await fetch(WA_API_URL, {
      method: "POST",
      headers: {
        authkey: AUTH_KEY,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    const json = await res.json() as Record<string, unknown>;

    if (json.hasError === false || json.status === "success") {
      result = { success: true, requestId: json.request_id as string, channel: "whatsapp" };
    } else {
      // Prefix the HTTP status — MSG91 returns 200 for template/param errors but
      // 4xx for auth and integrated-number problems, and the two need different fixes.
      result = { success: false, error: `HTTP ${res.status}: ${JSON.stringify(json.errors ?? json)}`, channel: "whatsapp" };
    }
  } catch (err) {
    console.error("[messaging] WhatsApp document network error:", err);
    result = { success: false, error: String(err), channel: "whatsapp" };
  }

  await logMessage({
    waMessageId:  result.requestId,
    channel:      "whatsapp",
    direction:    "outbound",
    toNumber,
    templateName: template,
    status:       result.success ? "sent" : "failed",
    entityType,
    entityId,
    errorMessage: result.error,
  });

  return result;
}

// ---------------------------------------------------------------------------
// SMS via MSG91 Flow API (fallback)
// ---------------------------------------------------------------------------

export async function sendSms(
  flowId: string,
  to: string,
  vars: Record<string, string>,
  opts?: { entityType?: string; entityId?: string; templateName?: string }
): Promise<SendResult> {
  if (!SMS_ENABLED) {
    console.info("[messaging] SMS disabled (MSG91_SMS_ENABLED not set) — skipping SMS send.");
    return { success: false, error: "SMS disabled", channel: "sms" };
  }
  if (!AUTH_KEY) {
    console.warn("[messaging] MSG91_AUTH_KEY not set — SMS disabled.");
    return { success: false, error: "SMS not configured", channel: "sms" };
  }

  const toNumber = normalisePhone(to);

  // MSG91 flow variables are case-sensitive and the DLT bodies use ##VAR1##.
  // Passing "var1" substitutes nothing and the SMS goes out with the value
  // blank — which is exactly how production sent "Dear , your payment of Rs.
  // is due" for months. Normalise varN -> VARN so that cannot recur.
  const normalisedVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) {
    normalisedVars[/^var\d+$/.test(k) ? k.toUpperCase() : k] = v;
  }

  const payload = {
    flow_id: flowId,
    sender: DLT_SENDER,
    recipients: [{ mobiles: toNumber, ...normalisedVars }],
  };

  let result: SendResult = { success: false, error: "Unknown error", channel: "sms" };

  try {
    const res = await fetch(SMS_API_URL, {
      method: "POST",
      headers: {
        authkey: AUTH_KEY,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    const json = await res.json() as Record<string, unknown>;

    if (json.type === "success" || json.status === "success") {
      // The Flow API returns the request ID in `message`, not `request_id`
      // (unlike the WhatsApp API). Without this fallback every SMS row is
      // stored with a null wa_message_id, so the delivery-report webhook can
      // never match it and the status is stuck at "sent" forever.
      const requestId = (json.request_id ?? json.message) as string | undefined;
      result = { success: true, requestId, channel: "sms" };
    } else {
      result = { success: false, error: `HTTP ${res.status}: ${JSON.stringify(json)}`, channel: "sms" };
    }
  } catch (err) {
    console.error("[messaging] SMS network error:", err);
    result = { success: false, error: String(err), channel: "sms" };
  }

  await logMessage({
    waMessageId:  result.requestId,
    channel:      "sms",
    direction:    "outbound",
    toNumber,
    templateName: opts?.templateName,
    status:       result.success ? "sent" : "failed",
    entityType:   opts?.entityType,
    entityId:     opts?.entityId,
    errorMessage: result.error,
  });

  return result;
}

// ---------------------------------------------------------------------------
// DLT SMS via MSG91 — exact-match registered templates
// ---------------------------------------------------------------------------

/**
 * Send a DLT-compliant SMS using MSG91 Flow API.
 * The message body is built from the registered template with variables
 * substituted in order. MSG91 requires a Flow per DLT template — set the
 * corresponding MSG91_SMS_FLOW_* env var, or pass `flowId` directly.
 */
export async function sendDltSms(
  templateKey: DltTemplateKey,
  to: string,
  variables: string[],
  opts?: { flowId?: string; entityType?: string; entityId?: string }
): Promise<SendResult> {
  if (!SMS_ENABLED) {
    console.info("[messaging] SMS disabled (MSG91_SMS_ENABLED not set) — skipping DLT SMS send.");
    return { success: false, error: "SMS disabled", channel: "sms" };
  }
  if (!AUTH_KEY) {
    console.warn("[messaging] MSG91_AUTH_KEY not set — DLT SMS disabled.");
    return { success: false, error: "SMS not configured", channel: "sms" };
  }

  const tpl = DLT_TEMPLATES[templateKey];
  if (variables.length !== tpl.vars) {
    console.error(`[messaging] DLT template "${templateKey}" expects ${tpl.vars} variable(s), got ${variables.length}`);
    return { success: false, error: `Variable count mismatch: expected ${tpl.vars}`, channel: "sms" };
  }

  // Suppress an identical resend inside MSG91's own dedup window. The payment
  // reminder cron makes two passes — billing statements, then other
  // receivables — and a customer appearing in both would otherwise be sent the
  // same SMS twice seconds apart. MSG91 discards the second with error 311, so
  // it never reached the customer, but it also never surfaced as a failure.
  // Keyed on the full message, so two genuinely different reminders still send.
  if (isDuplicateSend(`sms|${templateKey}|${normalisePhone(to)}|${variables.join("")}`)) {
    console.warn(`[messaging] Suppressed duplicate DLT SMS "${templateKey}" within ${DEDUP_WINDOW_MS}ms.`);
    return { success: false, error: "Duplicate suppressed", channel: "sms" };
  }

  // There is deliberately no `if (!tpl.id) return` guard here.
  //
  // `tpl.id` is the TRAI DLT template ID. It is documentation — MSG91 resolves
  // the DLT template from `flow_id`, and tpl.id is never part of the request
  // body below; it only reaches the DB in messageBody for traceability.
  //
  // Guarding on it took booking access PINs off SMS entirely: access_pin has
  // id "" pending TRAI approval, so every send returned here *before*
  // logMessage(), leaving no whatsapp_messages row at all. Combined with the
  // WhatsApp path being commented out (the booking_access_pin template is
  // REJECTED by Meta for INCORRECT_CATEGORY), guests silently stopped
  // receiving their door PIN by phone — last one logged was 28 May 2026 — and
  // nothing recorded the failure. Email was the only channel still delivering.
  //
  // Attempting the send is strictly better: MSG91_SMS_DLT_FLOW_ACCESS_PIN is
  // configured, so if TRAI has approved it, it works. If not, it fails with a
  // logged row that says so, which is visible instead of invisible.

  const toNumber = normalisePhone(to);

  // Build variable map: VAR1, VAR2, ... (MSG91 flow variable convention)
  const vars: Record<string, string> = {};
  variables.forEach((v, i) => { vars[`VAR${i + 1}`] = v; });

  // Determine which Flow ID to use
  const flowId = opts?.flowId || SMS_DLT_FLOWS[templateKey];
  if (!flowId) {
    const error = `No MSG91 flow ID configured for DLT template "${templateKey}" — set MSG91_SMS_DLT_FLOW_${templateKey.toUpperCase()}`;
    console.warn(`[messaging] ${error}`);
    // Logged, not just warned: a missing flow ID is a misconfiguration that
    // drops real messages, and a console warning on a serverless function is
    // not something anyone reads. A failed row makes it show up in the
    // messaging-health failure rate like any other failure.
    await logMessage({
      channel:      "sms",
      direction:    "outbound",
      toNumber:     normalisePhone(to),
      templateName: `dlt_${templateKey}`,
      status:       "failed",
      entityType:   opts?.entityType,
      entityId:     opts?.entityId,
      errorMessage: error,
    });
    return { success: false, error, channel: "sms" };
  }

  const payload = {
    flow_id: flowId,
    sender: DLT_SENDER,
    recipients: [{ mobiles: toNumber, ...vars }],
  };

  let result: SendResult = { success: false, error: "Unknown error", channel: "sms" };

  try {
    const res = await fetch(SMS_API_URL, {
      method: "POST",
      headers: {
        authkey: AUTH_KEY,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    const json = await res.json() as Record<string, unknown>;

    if (json.type === "success" || json.status === "success") {
      // The Flow API returns the request ID in `message`, not `request_id`
      // (unlike the WhatsApp API). Without this fallback every SMS row is
      // stored with a null wa_message_id, so the delivery-report webhook can
      // never match it and the status is stuck at "sent" forever.
      const requestId = (json.request_id ?? json.message) as string | undefined;
      result = { success: true, requestId, channel: "sms" };
    } else {
      result = { success: false, error: `HTTP ${res.status}: ${JSON.stringify(json)}`, channel: "sms" };
    }
  } catch (err) {
    console.error("[messaging] DLT SMS network error:", err);
    result = { success: false, error: String(err), channel: "sms" };
  }

  await logMessage({
    waMessageId:  result.requestId,
    channel:      "sms",
    direction:    "outbound",
    toNumber,
    templateName: `dlt_${templateKey}`,
    messageBody:  `DLT:${tpl.id || "unregistered"} PE:${DLT_PE_ID} FLOW:${flowId}`,
    status:       result.success ? "sent" : "failed",
    entityType:   opts?.entityType,
    entityId:     opts?.entityId,
    errorMessage: result.error,
  });

  return result;
}

// MSG91 Flow IDs for each DLT template (set in Vercel env vars)
const SMS_DLT_FLOWS: Record<DltTemplateKey, string | undefined> = {
  otp:              envStr("MSG91_SMS_DLT_FLOW_OTP"),
  booking:          envStr("MSG91_SMS_DLT_FLOW_BOOKING")          || SMS_FLOWS.booking,
  contract_welcome: envStr("MSG91_SMS_DLT_FLOW_CONTRACT_WELCOME"),
  contract_renewal: envStr("MSG91_SMS_DLT_FLOW_CONTRACT_RENEWAL"),
  payment_reminder: envStr("MSG91_SMS_DLT_FLOW_PAYMENT_REMINDER") || SMS_FLOWS.reminder,
  payment_followup: envStr("MSG91_SMS_DLT_FLOW_PAYMENT_FOLLOWUP"),
  // Set MSG91_SMS_DLT_FLOW_ACCESS_PIN once the DLT template is TRAI-approved
  access_pin:       envStr("MSG91_SMS_DLT_FLOW_ACCESS_PIN"),
};

// ---------------------------------------------------------------------------
// sendTemplate — WhatsApp first, SMS fallback if WhatsApp fails
// ---------------------------------------------------------------------------

/**
 * The SMS fallback routes through sendDltSms(), NOT the raw sendSms().
 *
 * It previously called sendSms() with lowercase `var1/var2/var3` keys. MSG91
 * flow variables are case-sensitive (the DLT bodies use ##VAR1##), so nothing
 * substituted and every fallback SMS went out with blank values — customers
 * received "Dear , your payment of Rs. is due for your workspace at The Work
 * Villa." That also caused MSG91 error 311 ("same request generated twice
 * within 10 seconds"): with all variables blank, two reminders to the same
 * person were byte-identical, so MSG91 discarded the second as a duplicate.
 *
 * sendDltSms() builds uppercase VARn and validates the count against the
 * registered DLT template, so a mismatch now fails loudly instead of sending
 * an empty message.
 */
export async function sendTemplate(
  options: SendTemplateOptions,
  smsFallback?: { template: DltTemplateKey; variables: string[] }
): Promise<SendResult> {
  const waResult = await sendWhatsApp(options);

  if (!waResult.success && smsFallback) {
    console.log(`[messaging] WhatsApp failed for ${options.template}, trying SMS fallback`);
    return sendDltSms(smsFallback.template, options.to, smsFallback.variables, {
      entityType: options.entityType,
      entityId:   options.entityId,
    });
  }

  return waResult;
}

// ---------------------------------------------------------------------------
// Convenience wrappers — same public API, MSG91 internals
// ---------------------------------------------------------------------------

export const messaging = {
  /**
   * Booking confirmation → guest / booker phone.
   * WhatsApp first, falling back to the DLT `booking` SMS
   * ("Dear {name}, your booking ... is confirmed. Booking Ref: {ref}.").
   */
  bookingConfirmation(
    to: string,
    guestName: string,
    bookingNumber: string,
    date: string,
    bookingId: string
  ) {
    return sendTemplate(
      { to, template: "booking_confirmation", params: [guestName, bookingNumber, date], entityType: "booking", entityId: bookingId },
      { template: "booking", variables: [guestName, bookingNumber] }
    );
  },

  /**
   * Billing statement ready → customer phone.
   * No SMS fallback — there is no DLT-registered template for this message.
   */
  billingStatementReady(
    to: string,
    customerName: string,
    statementNumber: string,
    amount: string,
    statementId: string
  ) {
    return sendTemplate(
      { to, template: "billing_statement_ready", params: [customerName, statementNumber, amount], entityType: "billing_statement", entityId: statementId }
    );
  },

  /**
   * Payment reminder → customer phone.
   * WhatsApp first, falling back to the DLT `payment_reminder` SMS
   * ("Dear {name}, your payment of Rs.{amount} is due ...").
   *
   * customerName is required by that DLT template. It used to receive the
   * invoice number in that slot, which would have read "Dear TWV-2026-0001".
   */
  paymentReminder(
    to: string,
    customerName: string,
    invoiceNumber: string,
    amount: string,
    dueDate: string,
    entityId: string,
    // The delivery webhook finds the customer through this, so it must name the
    // table entityId belongs to.
    entityType: "billing_statement" | "proposal" | "invoice" | "deposit_topup" = "billing_statement"
  ) {
    return sendTemplate(
      { to, template: "payment_reminder", params: [invoiceNumber, amount, dueDate], entityType, entityId },
      { template: "payment_reminder", variables: [customerName, amount] }
    );
  },

  /**
   * Internal new lead alert → each staff member's WhatsApp.
   * No SMS fallback for internal messages.
   */
  internalNewLead(
    staffPhone: string,
    leadName: string,
    company: string,
    source: string,
    leadId: string
  ) {
    return sendWhatsApp({
      to: staffPhone,
      template: "internal_new_lead",
      params: [leadName, company, source],
      entityType: "lead",
      entityId: leadId,
    });
  },

  /**
   * Check-in confirmation → guest / booker phone.
   * "Hi {{1}}, you're now checked in at {{2}} (Booking #{{3}}). Have a great session! – The Work Villa"
   */
  bookingCheckin(
    to: string,
    guestName: string,
    spaceName: string,
    bookingNumber: string,
    bookingId: string
  ) {
    return sendWhatsApp({
      to,
      template: "booking_checkin",
      params: [guestName, spaceName, bookingNumber],
      entityType: "booking",
      entityId: bookingId,
    });
  },

  /**
   * Check-out confirmation → guest / booker phone.
   * "Hi {{1}}, you've checked out of {{2}} (Booking #{{3}}). Thank you for visiting The Work Villa!"
   */
  bookingCheckout(
    to: string,
    guestName: string,
    spaceName: string,
    bookingNumber: string,
    bookingId: string
  ) {
    return sendWhatsApp({
      to,
      template: "booking_checkout",
      params: [guestName, spaceName, bookingNumber],
      entityType: "booking",
      entityId: bookingId,
    });
  },

  // proposalDepositRequest() and proposalInvoice() were removed. They sent the
  // templates "proposal_deposit_request" and "proposal_invoice", neither of
  // which exists in MSG91 — every call failed with "template name does not
  // exist in en". Their content is covered by the approved document templates
  // below: bookingConfirmationDocument() and invoiceDocument().

  // ── Document (PDF) wrappers ────────────────────────────────────────────────
  // Each requires a matching MSG91 template with a Document header.
  // Create in MSG91 → WhatsApp → Templates (Utility category, Document header).

  /**
   * Proposal PDF → lead phone during negotiation phase.
   * Template: twv_proposal_doc
   * Header: Document  |  Body: "Hi {{customer_name}}, please find attached proposal {{proposal_number}} from The Work Villa."
   */
  proposalDocument(
    to: string,
    customerName: string,
    proposalNumber: string,
    pdfUrl: string,
    proposalId: string
  ) {
    // proposal_send_doc uses named variables {{customer_name}} / {{proposal_number}}
    // so MSG91 component keys are "body_customer_name" / "body_proposal_number"
    return sendWhatsAppDocument({
      to,
      template: "twv_proposal_doc",
      documentUrl: pdfUrl,
      documentFilename: `${proposalNumber}.pdf`,
      namedParams: {
        body_customer_name: customerName,
        body_proposal_number: proposalNumber,
      },
      entityType: "proposal",
      entityId: proposalId,
    });
  },

  /**
   * Booking confirmation PDF → lead phone after acceptance.
   * Template: booking_confirmation_doc
   * Header: Document  |  Body: "Hi {{1}}, your proposal {{2}} has been accepted. Please pay the security deposit of Rs.{{3}} here: {{4}} to confirm your booking."
   */
  bookingConfirmationDocument(
    to: string,
    customerName: string,
    proposalNumber: string,
    depositAmount: string,
    depositLink: string,
    pdfUrl: string,
    proposalId: string
  ) {
    return sendWhatsAppDocument({
      to,
      template: "booking_confirmation_doc",
      documentUrl: pdfUrl,
      documentFilename: `${proposalNumber}-booking.pdf`,
      params: [customerName, proposalNumber, depositAmount, depositLink],
      entityType: "proposal",
      entityId: proposalId,
    });
  },

  /**
   * GST tax invoice, for the customer's records. No payment link.
   * Template: gst_invoice_copy_doc
   * Header: Document  |  Body: "Hi {{1}}, your GST tax invoice {{2}} for Rs.{{3}} from The Work Villa is attached for your records. Thank you!"
   */
  gstInvoiceCopy(
    to: string,
    [customerName, invoiceNumber, amount]: [string, string, string],
    pdfUrl: string,
    entity: InvoiceDocumentEntity
  ) {
    return sendWhatsAppDocument({
      to,
      template: "gst_invoice_copy_doc",
      documentUrl: pdfUrl,
      documentFilename: `${invoiceNumber.replace(/\//g, "-")}.pdf`,
      params: [customerName, invoiceNumber, amount],
      entityType: entity.type,
      entityId: entity.id,
    });
  },

  /**
   * Invoice PDF with a payment link (proformas, proposal invoices, VO renewals) → lead phone.
   * Template: gst_invoice_doc
   * Header: Document  |  Body: "Hi {{1}}, invoice {{2}} of Rs.{{3}} from The Work Villa is attached. Pay here: {{4}}"
   */
  invoiceDocument(
    to: string,
    customerName: string,
    invoiceNumber: string,
    totalAmount: string,
    paymentLink: string,
    pdfUrl: string,
    /**
     * What this invoice actually hangs off. Explicit rather than assumed:
     * this wrapper used to hardcode entity_type "proposal" while five callers
     * passed billing_statement, proforma_invoice and contract_payment ids into
     * it. The delivery webhook resolves the lead by branching on entity_type,
     * so every one of those messages fell through to no lead at all and logged
     * no activity — and an audit of them had to guess which table each id
     * belonged to. vo-renewal.ts bypassed this wrapper entirely to work around
     * it. Pass the truth here.
     */
    entity: InvoiceDocumentEntity
  ) {
    return sendWhatsAppDocument({
      to,
      template: "gst_invoice_doc",
      documentUrl: pdfUrl,
      documentFilename: `${invoiceNumber.replace(/\//g, "-")}.pdf`,
      params: [customerName, invoiceNumber, totalAmount, paymentLink],
      entityType: entity.type,
      entityId: entity.id,
    });
  },

  /**
   * Booking access PIN → guest / booker phone via WhatsApp.
   *
   * Template to create in MSG91 → WhatsApp → Templates (Utility category):
   *   Name: booking_access_pin
   *   Body: "Hi {{1}}, your door access PIN for booking {{2}} ({{3}} – {{4}}) at The Work Villa is: *{{5}}*. Use this PIN at the entry and room devices. Valid with a 5-minute buffer. – The Work Villa"
   *
   * Params: [guestName, bookingRef, startTime, endTime, pin]
   */
  bookingAccessPin(
    to: string,
    guestName: string,
    bookingRef: string,
    startTime: string,
    endTime: string,
    pin: string,
    bookingId: string
  ) {
    return sendWhatsApp({
      to,
      template: "booking_access_pin",
      params: [guestName, bookingRef, startTime, endTime, pin],
      entityType: "booking",
      entityId: bookingId,
    });
  },
};

// ---------------------------------------------------------------------------
// DLT SMS convenience wrappers — exact template match required by TRAI
// ---------------------------------------------------------------------------

export const dltSms = {
  /**
   * TWV_OTP_Transactional (1207177381203939088)
   * "Your OTP for The Work Villa is {#var#}. Valid for 10 minutes. Do not share this OTP. -Sree Design Infrastructure"
   */
  otp(to: string, otpCode: string, entityId?: string) {
    return sendDltSms("otp", to, [otpCode], { entityType: "otp", entityId });
  },

  /**
   * TWV_Booking_Confirmation (1207177381893627534)
   * "Dear {#var#}, your booking at The Work Villa is confirmed. Booking Ref: {#var#}. Our team will contact you shortly. -Sree Design Infrastructure"
   */
  bookingConfirmation(to: string, customerName: string, bookingRef: string, bookingId: string) {
    return sendDltSms("booking", to, [customerName, bookingRef], { entityType: "booking", entityId: bookingId });
  },

  /**
   * TWV_Contract_Welcome (1207177381491417204)
   * "Welcome to The Work Villa! Dear {#var#}, your workspace contract commences on {#var#}. We look forward to serving you. -Sree Design Infrastructure"
   */
  contractWelcome(to: string, customerName: string, startDate: string, caseId: string) {
    return sendDltSms("contract_welcome", to, [customerName, startDate], { entityType: "case", entityId: caseId });
  },

  /**
   * TWV_Contract_Renewal (1207177381386366257)
   * "Dear {#var#}, your workspace contract at The Work Villa is due for renewal on {#var#}. Please contact us to renew and continue uninterrupted service. -Sree Design Infrastructure"
   */
  contractRenewal(to: string, customerName: string, renewalDate: string, caseId: string) {
    return sendDltSms("contract_renewal", to, [customerName, renewalDate], { entityType: "case", entityId: caseId });
  },

  /**
   * TWV_Payment_Reminder (1207177381025319964)
   * "Dear {#var#}, your payment of Rs.{#var#} is due for your workspace at The Work Villa. Please pay to avoid disruption. -Sree Design Infrastructure"
   */
  paymentReminder(to: string, customerName: string, amount: string, paymentId: string) {
    return sendDltSms("payment_reminder", to, [customerName, amount], { entityType: "contract_payment", entityId: paymentId });
  },

  /**
   * TWV_Payment_Followup (1207177381424325525)
   * "Dear {#var#}, this is a reminder that your payment of Rs.{#var#} to The Work Villa is overdue. Please settle at the earliest. -Sree Design Infrastructure"
   */
  paymentFollowup(to: string, customerName: string, amount: string, paymentId: string) {
    return sendDltSms("payment_followup", to, [customerName, amount], { entityType: "contract_payment", entityId: paymentId });
  },

  /**
   * TWV_Access_PIN — MSG91 flow wired (6a117c270836a9277c0968a2), TRAI DLT approval pending.
   * Template body: "Dear {#var#}, your door access PIN for booking {#var#} at The Work Villa is {#var#}. Valid for your booking slot only. -Sree Design Infrastructure"
   * Variables: [guestName, bookingRef, pin]
   *
   * Will attempt to send now; MSG91 will activate when TRAI approves the DLT template.
   */
  accessPin(to: string, guestName: string, bookingRef: string, pin: string, bookingId: string) {
    return sendDltSms("access_pin", to, [guestName, bookingRef, pin], { entityType: "booking", entityId: bookingId });
  },
};

// Keep the old `whatsapp` export alias for any future call sites
export const whatsapp = messaging;

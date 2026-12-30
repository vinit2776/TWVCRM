/**
 * The approved wording of our WhatsApp templates, read from MSG91, so a send
 * preview can show the customer's message word for word with their details
 * filled in. The wording lives in MSG91 (approved by Meta), not in this code,
 * which is why it is fetched rather than copied here.
 *
 * Cached in memory for an hour: wording changes need Meta re-approval, so it
 * moves rarely, and a preview must not wait on MSG91 every time it opens.
 */

interface TemplateText {
  /** Body text with placeholders: {{1}} positional or {{name}} named. */
  body: string;
  /** The template carries a document (PDF) header. */
  hasDocument: boolean;
  status: string;
}

const CACHE_MS = 60 * 60 * 1000;
let cache: { at: number; byName: Map<string, TemplateText> } | null = null;

async function loadTemplates(): Promise<Map<string, TemplateText>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.byName;

  const sender = (process.env.MSG91_WHATSAPP_SENDER || "").trim();
  const authKey = (process.env.MSG91_AUTH_KEY || "").trim();
  if (!sender || !authKey) throw new Error("MSG91 is not configured");

  // Same endpoint the messaging-health audit uses; it 308-redirects, so follow.
  const res = await fetch(
    `https://control.msg91.com/api/v5/whatsapp/get-template/${encodeURIComponent(sender)}/`,
    {
      headers: { authkey: authKey, accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!res.ok) throw new Error(`MSG91 template API returned HTTP ${res.status}`);

  const json = (await res.json()) as {
    data?: Array<{
      name?: string;
      languages?: Array<{
        language?: string;
        status?: string;
        // MSG91 returns the template's parts under "code" (checked against the
        // live account on 22 Dec 2026); "components" is Meta's own name for them.
        code?: unknown;
        components?: unknown;
      }>;
    }>;
  };

  const byName = new Map<string, TemplateText>();
  for (const t of json.data ?? []) {
    if (!t.name) continue;
    // Only English is ever sent.
    const lang = (t.languages ?? []).find((l) => l.language === "en") ?? (t.languages ?? [])[0];
    const raw = Array.isArray(lang?.code) ? lang?.code : Array.isArray(lang?.components) ? lang?.components : [];
    const comps = raw as Array<{ type?: string; format?: string; text?: string }>;
    const body = comps.find((c) => (c.type || "").toUpperCase() === "BODY")?.text;
    if (!body) continue;
    byName.set(t.name, {
      body,
      hasDocument: comps.some(
        (c) => (c.type || "").toUpperCase() === "HEADER" && (c.format || "").toUpperCase() === "DOCUMENT",
      ),
      status: String(lang?.status ?? "unknown"),
    });
  }
  cache = { at: Date.now(), byName };
  return byName;
}

export interface RenderedWhatsApp {
  /** The message as the customer will read it, or null when the wording can't be read. */
  text: string | null;
  /** True when MSG91 reports the template approved (it will deliver). */
  approved: boolean;
  /** Why the wording isn't shown, when text is null. */
  problem?: string;
}

/**
 * Fills a template's placeholders. Positional params fill {{1}}, {{2}}…;
 * named params fill {{customer_name}} etc. Named keys may carry MSG91's
 * "body_" prefix, as the senders in whatsapp.ts pass them.
 */
export function fillTemplate(body: string, params: string[] | Record<string, string>): string {
  if (Array.isArray(params)) {
    return body.replace(/\{\{(\d+)\}\}/g, (m, n) => params[Number(n) - 1] ?? m);
  }
  const named: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) named[k.replace(/^body_/, "")] = v;
  return body.replace(/\{\{([a-zA-Z_][\w]*)\}\}/g, (m, key) => named[key] ?? m);
}

export async function renderWhatsAppTemplate(
  name: string,
  params: string[] | Record<string, string>,
): Promise<RenderedWhatsApp> {
  try {
    const t = (await loadTemplates()).get(name);
    if (!t) return { text: null, approved: false, problem: `Template "${name}" isn't in MSG91, so it won't deliver.` };
    return { text: fillTemplate(t.body, params), approved: t.status === "approved" };
  } catch (err) {
    console.warn("[whatsapp-template-text] could not read templates:", err instanceof Error ? err.message : err);
    return { text: null, approved: false, problem: "The WhatsApp wording couldn't be loaded from MSG91 just now." };
  }
}

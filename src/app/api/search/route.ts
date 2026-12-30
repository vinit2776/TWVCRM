import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { phoneMatchClauses } from "@/lib/phone-search";
import { isInboxRole } from "@/lib/tally-handoff";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  cleanSearchTerm, searchSectionsFor, searchWords,
  type SearchGroups, type SearchHit, type SearchSection,
} from "@/lib/global-search";

export const dynamic = "force-dynamic";

const PER_SECTION = 5;
/** Matching customers whose records are pulled into the other sections. */
const LEAD_POOL = 40;
const LEAD = "first_name, last_name, company";

interface LeadName {
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
}

/** Embeds come back as an object or a list, depending on how the types read the key. */
function one<T>(embed: T | T[] | null | undefined): T | undefined {
  return (Array.isArray(embed) ? embed[0] : embed) ?? undefined;
}

function who(embed: unknown): string {
  const lead = one(embed as LeadName | LeadName[] | null | undefined);
  if (!lead) return "";
  const person = [lead.first_name, lead.last_name].filter(Boolean).join(" ");
  return [lead.company, person].filter(Boolean).join(" · ");
}

const line = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
const words = (status: string | null | undefined) => (status ?? "").replace(/_/g, " ");

/**
 * GET /api/search?q=<term> — the ⌘K search. A customer's name, company, phone
 * or email brings up everything of theirs, grouped by section; a document
 * number brings up that document.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("role").eq("auth_id", user.id).maybeSingle();
  const role = dbUser?.role as string | undefined;
  const allowed = new Set<SearchSection>(searchSectionsFor(role));

  const term = cleanSearchTerm(request.nextUrl.searchParams.get("q") || "");
  if (term.length < 2 || allowed.size === 0) return NextResponse.json({ groups: {} });
  const pattern = `%${term}%`;
  const failed: SearchSection[] = [];

  let leadQuery = supabase
    .from("leads")
    .select(`id, email, phone, ${LEAD}`)
    .is("archived_at", null);
  for (const word of searchWords(term)) {
    leadQuery = leadQuery.or(
      [
        ...["first_name", "last_name", "company", "aggregator_contact_name", "email", "phone", "mobile"].map(
          (col) => `${col}.ilike.%${word}%`,
        ),
        ...phoneMatchClauses(word, ["phone", "mobile"]),
      ].join(","),
    );
  }
  const { data: leads, error: leadError } = await leadQuery
    .order("created_at", { ascending: false })
    .limit(LEAD_POOL);
  if (leadError) return NextResponse.json({ error: leadError.message }, { status: 500 });
  const leadIds = (leads || []).map((l) => l.id as string);

  /** `or()` filter: a document number matches, or it belongs to a matching customer. */
  const matching = (numberColumns: string[], extra: string[] = []) =>
    [
      ...numberColumns.map((c) => `${c}.ilike.${pattern}`),
      ...extra,
      ...(leadIds.length ? [`lead_id.in.(${leadIds.join(",")})`] : []),
    ].join(",");

  const groups: SearchGroups = {};
  const put = (section: SearchSection, hits: SearchHit[]) => {
    if (hits.length) groups[section] = hits.slice(0, PER_SECTION);
  };

  put("leads", (leads || []).map((l) => ({
    id: l.id,
    label: [l.first_name, l.last_name].filter(Boolean).join(" ") || l.company || "(unnamed)",
    description: line(l.company, l.email, l.phone),
    href: `/leads/${l.id}`,
  })));

  const tasks: Promise<void>[] = [];
  const section = (name: SearchSection, run: () => Promise<SearchHit[]>) => {
    if (!allowed.has(name)) return;
    tasks.push(run().then((hits) => put(name, hits)).catch(() => { failed.push(name); }));
  };
  const rows = <T,>(res: { data: T[] | null; error: unknown }): T[] => {
    if (res.error) throw res.error;
    return res.data || [];
  };

  section("proposals", async () =>
    rows(await supabase
      .from("proposals")
      .select(`id, proposal_number, status, total_amount, lead:leads!proposals_lead_id_fkey(${LEAD})`)
      .or(matching(["proposal_number"]))
      .order("created_at", { ascending: false })
      .limit(PER_SECTION))
      .map((p) => ({
        id: p.id,
        label: line(p.proposal_number, who(p.lead)),
        description: line(words(p.status), formatCurrency(Number(p.total_amount || 0))),
        href: `/proposals/${p.id}`,
      })));

  section("deposits", async () =>
    rows(await supabase
      .from("proposals")
      .select(`id, proposal_number, security_deposit_amount, deposit_payment_amount, deposit_payment_status,
        deposit_accounted, lead:leads!proposals_lead_id_fkey(${LEAD}),
        parts:proposal_deposit_instalments(status, accounted)`)
      .or("security_deposit_amount.gt.0,deposit_payment_amount.gt.0")
      .or(matching(["proposal_number"]))
      .order("created_at", { ascending: false })
      .limit(PER_SECTION))
      .map((p) => {
        const paidParts = (p.parts || []).filter((r) => r.status === "paid");
        const received = p.deposit_payment_status === "paid" || paidParts.length > 0;
        const booked = paidParts.length ? paidParts.every((r) => r.accounted) : !!p.deposit_accounted;
        const state = !received
          ? "Awaiting payment"
          : booked
            ? "Booked in Tally"
            : "Pending in Tally";
        const part = received && p.deposit_payment_status !== "paid" ? "Part received" : null;
        return {
          id: p.id,
          label: line(who(p.lead), p.proposal_number),
          description: line(part, state, formatCurrency(Number(p.deposit_payment_amount || p.security_deposit_amount || 0))),
          href: received && isInboxRole(role)
            ? `/accounting/inbox?tab=deposits&status=${booked ? "closed" : "open"}&q=${encodeURIComponent(p.proposal_number)}`
            : `/proposals/${p.id}`,
        };
      }));

  section("contracts", async () =>
    rows(await supabase
      .from("contracts")
      .select(`id, contract_number, status, start_date, lead:leads!contracts_lead_id_fkey(${LEAD})`)
      .or(matching(["contract_number"]))
      .order("created_at", { ascending: false })
      .limit(PER_SECTION))
      .map((c) => ({
        id: c.id,
        label: line(c.contract_number, who(c.lead)),
        description: line(words(c.status), c.start_date ? `from ${formatDate(c.start_date)}` : null),
        href: `/contracts/${c.id}`,
      })));

  section("bookings", async () => {
    const guest = ["guest_name", "guest_company", "guest_email", "guest_phone", "booker_phone"].map(
      (c) => `${c}.ilike.${pattern}`,
    );
    return rows(await supabase
      .from("bookings")
      .select(`id, booking_number, booking_date, status, guest_name, guest_company, total_amount_with_gst,
        lead:leads!bookings_lead_id_fkey(${LEAD})`)
      .or(matching(["booking_number"], [...guest, ...phoneMatchClauses(term, ["guest_phone", "booker_phone"])]))
      .order("booking_date", { ascending: false })
      .limit(PER_SECTION))
      .map((b) => ({
        id: b.id,
        label: line(b.booking_number, who(b.lead) || line(b.guest_company, b.guest_name)),
        description: line(b.booking_date ? formatDate(b.booking_date) : null, words(b.status),
          formatCurrency(Number(b.total_amount_with_gst || 0))),
        href: `/bookings/${b.id}`,
      }));
  });

  section("billing", async () => {
    // Older statements carry no lead of their own, only the proposal or contract.
    const linked: string[] = [];
    if (leadIds.length) {
      const [proposals, contracts] = await Promise.all([
        supabase.from("proposals").select("id").in("lead_id", leadIds).limit(100),
        supabase.from("contracts").select("id").in("lead_id", leadIds).limit(100),
      ]);
      const proposalIds = rows(proposals).map((r) => r.id);
      const contractIds = rows(contracts).map((r) => r.id);
      if (proposalIds.length) linked.push(`proposal_id.in.(${proposalIds.join(",")})`);
      if (contractIds.length) linked.push(`contract_id.in.(${contractIds.join(",")})`);
    }
    return rows(await supabase
      .from("billing_statements")
      .select(`id, statement_number, gst_invoice_number, status, payment_status, total_amount,
        lead:leads!billing_statements_lead_id_fkey(${LEAD}),
        contract:contracts!billing_statements_contract_id_fkey(lead:leads!contracts_lead_id_fkey(${LEAD})),
        proposal:proposals!billing_statements_proposal_id_fkey(lead:leads!proposals_lead_id_fkey(${LEAD}))`)
      .or(matching(["statement_number", "gst_invoice_number"], linked))
      .order("created_at", { ascending: false })
      .limit(PER_SECTION))
      .map((s) => ({
        id: s.id,
        label: line(
          s.statement_number,
          who(s.lead) || who(one(s.contract)?.lead) || who(one(s.proposal)?.lead),
        ),
        description: line(s.gst_invoice_number, words(s.status === "voided" ? "voided" : s.payment_status || s.status),
          formatCurrency(Number(s.total_amount || 0))),
        href: `/billing?statement=${s.id}`,
      }));
  });

  section("proforma", async () =>
    rows(await supabase
      .from("proforma_invoices")
      .select(`id, invoice_number, title, status, total_amount, lead:leads!proforma_invoices_lead_id_fkey(${LEAD})`)
      .or(matching(["invoice_number", "gst_invoice_number"]))
      .order("created_at", { ascending: false })
      .limit(PER_SECTION))
      .map((i) => ({
        id: i.id,
        label: line(i.invoice_number, who(i.lead)),
        description: line(i.title, words(i.status), formatCurrency(Number(i.total_amount || 0))),
        href: `/invoices?search=${encodeURIComponent(i.invoice_number)}`,
      })));

  await Promise.all(tasks);
  return NextResponse.json({ groups, failed });
}

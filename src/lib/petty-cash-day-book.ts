// The 6:30 pm petty cash email, built from cash slips and the cash box. Building is kept apart from
// sending so it can be checked without emailing anyone.
import type { SupabaseClient } from "@supabase/supabase-js";
import { escapeHtml } from "@/lib/html";

type One<T> = T | T[] | null;
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** The 24 hours ending 6:30 pm India time on `date`, so nothing falls between two emails. */
export function dayBookWindow(date: string) {
  const end = new Date(`${date}T18:30:00+05:30`);
  return { from: new Date(end.getTime() - 86_400_000).toISOString(), to: end.toISOString() };
}

interface Given { slip_number: string; person_name: string; amount: number | string; method: string; giver: One<{ full_name: string }> }
interface Accepted {
  amount: number | string; description: string;
  head: One<{ name: string }>; slip: One<{ slip_number: string; person_name: string }>;
}

const th = (t: string, right = false) => `<th style="padding:6px 8px;text-align:${right ? "right" : "left"};font-size:12px;color:#6b7280">${t}</th>`;
const td = (t: string, right = false) => `<td style="padding:6px 8px;border-bottom:1px solid #f0f0f0;text-align:${right ? "right" : "left"};font-size:13px">${escapeHtml(t)}</td>`;
const table = (title: string, head: string, rows: string) => rows
  ? `<h3 style="color:#374151">${title}</h3><table style="width:100%;border-collapse:collapse;margin-bottom:20px"><thead><tr style="background:#f9fafb">${head}</tr></thead><tbody>${rows}</tbody></table>`
  : "";

/** null when nothing was given or accepted in the window. */
export async function buildDayBook(admin: SupabaseClient, date: string): Promise<{ subject: string; html: string } | null> {
  const { from, to } = dayBookWindow(date);
  const [givenRes, acceptedRes, boxRes] = await Promise.all([
    // Cash handed to a person; a spend straight from the box appears under spending only.
    admin.from("petty_cash_slips")
      .select("slip_number, person_name, amount, method, giver:users!petty_cash_slips_given_by_fkey(full_name)")
      .eq("kind", "cash").neq("status", "cancelled").gt("given_at", from).lte("given_at", to).order("given_at"),
    admin.from("petty_cash_slip_lines")
      .select(`amount, description, head:petty_cash_heads!petty_cash_slip_lines_head_id_fkey(name),
        slip:petty_cash_slips!inner(slip_number, person_name, status)`)
      .eq("status", "accepted").neq("kind", "return").neq("slip.status", "cancelled")
      .gt("reviewed_at", from).lte("reviewed_at", to).order("reviewed_at"),
    admin.from("petty_cash_box_ledger").select("balance_after").lte("created_at", to).order("seq", { ascending: false }).limit(1),
  ]);
  const error = givenRes.error ?? acceptedRes.error ?? boxRes.error;
  if (error) throw new Error(error.message);
  const given = (givenRes.data ?? []) as unknown as Given[];
  const accepted = (acceptedRes.data ?? []) as unknown as Accepted[];
  if (given.length === 0 && accepted.length === 0) return null;

  const spend = accepted.reduce((s, l) => s + Number(l.amount), 0);
  const issued = given.reduce((s, g) => s + Number(g.amount), 0);
  const box = Number(boxRes.data?.[0]?.balance_after ?? 0);
  const heads = new Map<string, number>();
  for (const l of accepted) {
    const name = one(l.head)?.name ?? "No head";
    heads.set(name, (heads.get(name) ?? 0) + Number(l.amount));
  }
  const day = new Date(`${date}T12:00:00+05:30`).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata", weekday: "long", year: "numeric", month: "long", day: "numeric",
  });
  const tile = (label: string, value: string) =>
    `<td style="background:#fef3c7;padding:12px 16px;border-radius:8px"><div style="font-size:12px;color:#92400e">${label}</div><div style="font-size:20px;font-weight:bold;color:#92400e">${value}</div></td>`;

  const html = `<div style="font-family:Arial,sans-serif;max-width:700px;margin:0 auto">
<h2 style="color:#1a1a1a;border-bottom:2px solid #f59e0b;padding-bottom:8px">Petty Cash Day Book — ${day}</h2>
<p style="color:#6b7280;font-size:12px">From 6:30 pm the day before to 6:30 pm.</p>
<table style="width:100%;border-spacing:8px"><tr>${tile("Spending accepted", inr(spend))}${tile("Cash given", inr(issued))}${tile("Cash in box", inr(box))}</tr></table>
${table("Spend by head", th("Head") + th("Amount", true),
    [...heads.entries()].sort((a, b) => b[1] - a[1]).map(([n, t]) => `<tr>${td(n)}${td(inr(t), true)}</tr>`).join(""))}
${table(`Accepted spending (${accepted.length})`, th("Person") + th("Slip") + th("Head") + th("Description") + th("Amount", true),
    accepted.map((l) => `<tr>${td(one(l.slip)?.person_name ?? "—")}${td(one(l.slip)?.slip_number ?? "—")}${td(one(l.head)?.name ?? "—")}${td(l.description)}${td(inr(Number(l.amount)), true)}</tr>`).join(""))}
${table(`Cash given (${given.length})`, th("Person") + th("Slip") + th("Method") + th("Given by") + th("Amount", true),
    given.map((g) => `<tr>${td(g.person_name)}${td(g.slip_number)}${td(g.method)}${td(one(g.giver)?.full_name ?? "—")}${td(inr(Number(g.amount)), true)}</tr>`).join(""))}
<p style="color:#9ca3af;font-size:12px;margin-top:24px">This is an automated email from TWV CRM Petty Cash.</p>
</div>`;
  return { subject: `Petty Cash Day Book — ${date}`, html };
}

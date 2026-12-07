import { describe, expect, it } from "vitest";
import { parseVoReminderMode, planVoReminders, type VoReminderRow, type VoReminderSettings } from "../vo-reminder-plan";
import { buildVoReminderEmail } from "../vo-reminder-email";

const NOW = new Date("2026-12-10T06:00:00Z"); // 10 Dec 2026, 11:30 IST
const live: VoReminderSettings = { mode: "live", goLiveAt: "2026-11-01T00:00:00Z" };
const row = (o: Partial<VoReminderRow> & { id: string }): VoReminderRow => ({
  statement_number: `BS-${o.id}`, statement_type: "vo_case", due_date: "2026-12-10", balance_due: 1000,
  created_at: "2026-12-01T00:00:00Z", delivered: true, on_hold: false, reminder_count: 0, last_reminder_sent_at: null,
  reminder_enrolled_at: null, case_number: `C-${o.id}`, client_name: "Client", party: { key: "agg:A", name: "Agg", heldReason: null }, ...o,
});
const plan = (rows: VoReminderRow[], s = live) => planVoReminders(rows, s, NOW);

describe("parseVoReminderMode", () => {
  it("missing or unknown is off", () => {
    expect(parseVoReminderMode(null)).toBe("off");
    expect(parseVoReminderMode("LIVE")).toBe("off");
    expect(parseVoReminderMode("live")).toBe("live");
    expect(parseVoReminderMode("dry_run")).toBe("dry_run");
  });
});

describe("planVoReminders", () => {
  it("due today sends one email carrying every invoice, including one not yet due", () => {
    const [p] = plan([row({ id: "1" }), row({ id: "2", due_date: "2026-12-20" })]);
    expect(p).toMatchObject({ decision: "send", willSend: true, stageIndex: 0 });
    expect(p.rows).toHaveLength(2);
    expect(p.stampIds).toEqual(["1"]);
  });
  it("pre-due invoices alone never trigger", () => {
    expect(plan([row({ id: "1", due_date: "2026-12-20" })])[0].decision).toBe("wait");
  });
  it("tone follows the most overdue invoice", () => {
    const [p] = plan([row({ id: "1", due_date: "2026-11-10", reminder_count: 0 }), row({ id: "2" })]);
    expect(p.stageIndex).toBe(5); // 30 days overdue is the continued follow-up stage
  });
  it("a stage already sent does not fire again; the terminal stage repeats after 3 days", () => {
    const sent = row({ id: "1", due_date: "2026-11-01", reminder_count: 6, last_reminder_sent_at: "2026-12-09T00:00:00Z" });
    expect(plan([sent])[0].decision).toBe("wait");
    const again = row({ id: "1", due_date: "2026-11-01", reminder_count: 6, last_reminder_sent_at: "2026-12-05T00:00:00Z" });
    expect(plan([again])[0].decision).toBe("send");
    const midStage = row({ id: "1", due_date: "2026-12-05", reminder_count: 4, last_reminder_sent_at: "2026-12-01T00:00:00Z" });
    expect(plan([midStage])[0].decision).toBe("wait");
  });
  it("one email per party per 48 hours", () => {
    const [p] = plan([row({ id: "1" }), row({ id: "2", reminder_count: 3, last_reminder_sent_at: "2026-12-09T08:00:00Z", due_date: "2026-12-08" })]);
    expect(p.decision).toBe("wait");
    expect(p.reason).toMatch(/48 hours/);
  });
  it("null go-live holds everyone; unsigned backlog holds the whole party", () => {
    expect(plan([row({ id: "1" })], { mode: "live", goLiveAt: null })[0].decision).toBe("held");
    const [p] = plan([row({ id: "1", created_at: "2026-10-01T00:00:00Z" }), row({ id: "2" })]);
    expect(p).toMatchObject({ decision: "held", willSend: false });
    expect(p.reason).toMatch(/awaiting sign-off/);
  });
  it("signed-off backlog sends, capped at the gentle stage with no management copy", () => {
    const [p] = plan([row({ id: "1", created_at: "2026-10-01T00:00:00Z", due_date: "2026-10-15", reminder_enrolled_at: "2026-12-09T00:00:00Z" })]);
    expect(p).toMatchObject({ decision: "send", cappedForBacklog: true, stageIndex: 1 });
  });
  it("only live mode sends; dry run and off report the decision", () => {
    expect(plan([row({ id: "1" })], { ...live, mode: "dry_run" })[0]).toMatchObject({ decision: "send", willSend: false });
    expect(plan([row({ id: "1" })], { ...live, mode: "off" })[0]).toMatchObject({ decision: "send", willSend: false });
  });
  it("excludes on-hold, paid, and never-delivered invoices (the last are reported)", () => {
    const [p] = plan([row({ id: "1" }), row({ id: "2", on_hold: true }), row({ id: "3", balance_due: 0 }), row({ id: "4", delivered: false })]);
    expect(p.rows.map((r) => r.id)).toEqual(["1"]);
    expect(p.undelivered).toEqual(["BS-4"]);
  });
  it("renewal bills are listed and totalled but do not start an email", () => {
    expect(plan([row({ id: "1", statement_type: "vo_renewal" })])[0].decision).toBe("wait");
    const [p] = plan([row({ id: "1", statement_type: "vo_renewal" }), row({ id: "2" })]);
    expect(p).toMatchObject({ decision: "send", totalBalance: 2000 });
  });
  it("a partly paid invoice counts its balance; totals split overdue", () => {
    const [p] = plan([row({ id: "1", balance_due: 400, due_date: "2026-12-01" }), row({ id: "2", balance_due: 600, due_date: "2026-12-30" })]);
    expect(p).toMatchObject({ totalBalance: 1000, overdueBalance: 400 });
  });
  it("an invoice with no resolved party is held on its own", () => {
    const [p] = plan([row({ id: "1", party: { key: null, name: "(unknown)", heldReason: "bill_to is not set" } })]);
    expect(p).toMatchObject({ decision: "held", reason: "bill_to is not set" });
  });
  it("two parties are planned separately", () => {
    expect(plan([row({ id: "1" }), row({ id: "2", party: { key: "client:x", name: "X", heldReason: null } })])).toHaveLength(2);
  });
});

describe("buildVoReminderEmail", () => {
  const [p] = plan([row({ id: "1", client_name: "A <b>&</b> Co", pay_url: undefined } as never), row({ id: "2", due_date: "2026-12-20" })]);
  it("lists case and customer, totals, and escapes names", () => {
    const e = buildVoReminderEmail(p, p.rows, "2026-12-10");
    expect(e.html).toContain("C-1");
    expect(e.html).toContain("A &lt;b&gt;&amp;&lt;/b&gt; Co");
    expect(e.html).not.toContain("<b>&</b>");
    expect(e.html).toContain("Due in 10 days");
    expect(e.html).toContain("₹2,000");
    expect(e.subject).toMatch(/2 invoices/);
  });
  it("only http(s) pay links are included", () => {
    const rows = [{ ...p.rows[0], pay_url: "javascript:alert(1)" }, { ...p.rows[1], pay_url: "https://pay.example/x" }];
    const e = buildVoReminderEmail(p, rows, "2026-12-10");
    expect(e.html).not.toContain("javascript:");
    expect(e.html).toContain('href="https://pay.example/x"');
  });
  it("an ad-hoc case invoice older than go-live is not backlog: it is already chased today", () => {
    const old = row({ id: "1", statement_type: "usage", created_at: "2026-10-01T00:00:00Z", backlog_exempt: true });
    expect(plan([old])[0]).toMatchObject({ decision: "send", willSend: true });
    const notExempt = row({ id: "2", created_at: "2026-10-01T00:00:00Z" });
    expect(plan([notExempt])[0].decision).toBe("held");
  });
  it("an exempt ad-hoc invoice does not release a held VO invoice of the same party", () => {
    const rows = [row({ id: "1", statement_type: "usage", created_at: "2026-10-01T00:00:00Z", backlog_exempt: true }), row({ id: "2", created_at: "2026-10-01T00:00:00Z" })];
    expect(plan(rows)[0].decision).toBe("held");
  });
});

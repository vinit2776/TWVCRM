import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Migration 00789 leaves vendor bills, payments and TDS rows writable by the service role only.
// This catches new code that writes them with the signed-in user's access, before it reaches a user.

const SRC = path.resolve(__dirname, "../..");

/** Helpers that write through a client passed in; their callers are checked below. */
const TAKES_CLIENT = [
  "lib/vendor-bills.ts",
  "lib/procurement/amc-bill-auto-approve.ts",
  "lib/procurement/recurring-bill-rules-server.ts",
  "lib/procurement/bill-deductions-server.ts",
  "lib/procurement/billing-accounts-server.ts",
  "lib/procurement/terminate-open-bills-server.ts",
  "lib/electricity-reject.ts",
  "lib/approval-expiry-run.ts",
];

const WRITE = /\b([\w$]+(?:\(\))?)\s*\.from\(\s*["'](?:vendor_bills|vendor_bill_payments|vendor_bill_tds)["']\s*\)\s*\.(?:insert|update|upsert|delete)\b/g;
const HELPER_CALL = /(?<!function )\b(?:createVendorBill|tryAutoApproveBill|tryAutoApproveAmcBill|addBillDeduction|linkBillToAccount|withdrawOpenBillsOfTerminatedAmc|autoApproveCapturedBill|rejectElectricityBill|runApprovalExpiry)\(\s*([\w$]+(?:\(\))?)/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : sources(full);
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

/** True when `name` can only be the service-role client in this file. */
function isServiceClient(code: string, name: string): boolean {
  if (name === "createAdminClient()") return true;
  const declared = (value: string) => new RegExp(`const ${name} = ${value}`).test(code);
  return declared("createAdminClient\\(\\)") && !declared("await createClient\\(\\)");
}

describe("vendor bill writes use the service role", () => {
  const files = sources(SRC).map((f) => ({ file: path.relative(SRC, f), code: readFileSync(f, "utf8") }))
    // Only these can match, and scanning every file is slow.
    .filter((f) => /vendor_bill|VendorBill|AutoApprove|BillDeduction|BillToAccount|TerminatedAmc|autoApprove/.test(f.code));

  it("finds the writers it is meant to check", () => {
    expect(files.flatMap((f) => [...f.code.matchAll(WRITE)]).length).toBeGreaterThan(10);
  });

  it("has no direct write with another client", () => {
    const offenders = files
      .filter((f) => !TAKES_CLIENT.includes(f.file))
      .flatMap((f) =>
        [...f.code.matchAll(WRITE)]
          .filter((m) => !isServiceClient(f.code, m[1]))
          .map((m) => `${f.file}: ${m[1]}`),
      );
    expect(offenders).toEqual([]);
  });

  it("passes the service client to the helpers that write", () => {
    const offenders = files
      .filter((f) => !TAKES_CLIENT.includes(f.file))
      .flatMap((f) =>
        [...f.code.matchAll(HELPER_CALL)]
          .filter((m) => !isServiceClient(f.code, m[1]))
          .map((m) => `${f.file}: ${m[0]}`),
      );
    expect(offenders).toEqual([]);
  });
});

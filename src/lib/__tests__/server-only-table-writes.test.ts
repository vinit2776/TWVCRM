import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Signed-in users have no write policy on these tables (migration 00792). A
// write through a session client does not fail loudly: an UPDATE or DELETE
// changes no rows and returns no error. So it has to be caught here.
const SERVER_ONLY = [
  "contracts",
  "proposals",
  "billing_payments",
  "deposit_topups",
  "deposit_adjustments",
  "billing_dispatch_runs",
  "billing_dispatch_jobs",
];

const WRITE = new RegExp(
  `\\.from\\(\\s*["'\`](?:${SERVER_ONLY.join("|")})["'\`]\\s*\\)\\s*\\.\\s*(?:insert|update|upsert|delete)\\b`,
  "g",
);
const SERVICE_FACTORY = /create(?:Admin|Service)Client/;
// Shared helpers take the client as a parameter; by convention a service-role one is named like this.
const SERVICE_NAMES = new Set(["admin", "adminSupabase", "adminClient"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

function usesServiceRole(before: string): boolean {
  if (/create(?:Admin|Service)Client\([^()]*\)\s*$/.test(before)) return true;
  const receiver = before.match(/(\w+)\s*$/)?.[1];
  if (!receiver) return false;
  const declared = [...before.matchAll(new RegExp(`\\b(?:const|let)\\s+${receiver}\\s*=\\s*([^;\\n]+)`, "g"))].pop();
  return declared ? SERVICE_FACTORY.test(declared[1]) : SERVICE_NAMES.has(receiver);
}

describe("server-only tables", () => {
  it("are only written with the service role", () => {
    const offenders: string[] = [];
    let writes = 0;
    for (const path of sourceFiles(join(process.cwd(), "src"))) {
      const source = readFileSync(path, "utf8");
      for (const match of source.matchAll(WRITE)) {
        writes += 1;
        const before = source.slice(0, match.index);
        if (!usesServiceRole(before)) offenders.push(`${path}:${before.split("\n").length}`);
      }
    }
    expect(writes).toBeGreaterThan(50);
    expect(offenders).toEqual([]);
  });
});

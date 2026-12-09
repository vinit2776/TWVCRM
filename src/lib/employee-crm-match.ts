/**
 * Suggest which CRM users a staff record might be. Pure: the caller passes the
 * users already loaded and the ids that are already linked. Never links by
 * itself; the page shows these as suggestions and a person clicks Link.
 */

export interface MatchEmployee {
  full_name: string;
  email: string | null;
  phone: string | null;
}

export interface MatchUser {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  role: string;
  is_active: boolean;
}

export type MatchReason = "email" | "phone" | "name";

export interface CrmUserMatch {
  user: MatchUser;
  reasons: MatchReason[];
}

function digits(phone: string | null): string {
  return (phone ?? "").replace(/\D/g, "").slice(-10);
}

function normName(name: string): string {
  return name.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
}

/** Strongest matches first: email, then phone, then name. Users already linked are excluded. */
export function matchCrmUsers(
  employee: MatchEmployee,
  users: MatchUser[],
  linkedUserIds: Set<string>
): CrmUserMatch[] {
  const email = employee.email?.trim().toLowerCase() || null;
  const phone = digits(employee.phone);
  const name = normName(employee.full_name);

  const out: CrmUserMatch[] = [];
  for (const user of users) {
    if (linkedUserIds.has(user.id)) continue;
    const reasons: MatchReason[] = [];
    if (email && user.email?.trim().toLowerCase() === email) reasons.push("email");
    if (phone.length === 10 && digits(user.phone) === phone) reasons.push("phone");
    if (name.length >= 3 && normName(user.full_name) === name) reasons.push("name");
    if (reasons.length > 0) out.push({ user, reasons });
  }

  const weight = (m: CrmUserMatch) =>
    (m.reasons.includes("email") ? 100 : 0) + (m.reasons.includes("phone") ? 10 : 0) + (m.reasons.includes("name") ? 1 : 0);
  return out.sort((a, b) => weight(b) - weight(a));
}

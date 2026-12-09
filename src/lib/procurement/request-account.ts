import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { MIN_ACCOUNT_KEY_LENGTH, normaliseAccountNumber } from "./billing-accounts";
import { ensureBillingAccount, loadAccount } from "./billing-accounts-server";

// Adding an account changes which bills can skip approval, so it is limited to the roles that record bills.
const CAN_ADD_ACCOUNT = ["admin", "manager", "office_admin"];

/** The two fields a material request accepts: a saved account, or one to add. */
export const requestAccountFields = {
  billing_account_id: z.string().uuid().nullish(),
  new_billing_account: z.object({
    vendor_id: z.string().uuid(),
    account_number: z.string().trim().min(MIN_ACCOUNT_KEY_LENGTH).max(60),
    label: z.string().trim().min(1).max(80),
  }).nullish(),
};

export async function resolveRequestAccount(
  user: { id: string; role: string },
  input: {
    billing_account_id?: string | null;
    new_billing_account?: { vendor_id: string; account_number: string; label: string } | null;
  },
): Promise<{ accountId: string | null } | { error: string; status: number }> {
  const admin = createAdminClient();
  const fresh = input.new_billing_account;
  if (fresh) {
    if (!CAN_ADD_ACCOUNT.includes(user.role)) {
      return { error: "Ask an admin or office admin to add the new account", status: 403 };
    }
    if (normaliseAccountNumber(fresh.account_number).length < MIN_ACCOUNT_KEY_LENGTH) {
      return { error: "Enter the account number as printed on the bill", status: 400 };
    }
    const accountId = await ensureBillingAccount(admin, {
      vendorId: fresh.vendor_id, userId: user.id, account_number: fresh.account_number, label: fresh.label,
    });
    return accountId ? { accountId } : { error: "Could not save the account", status: 500 };
  }
  if (!input.billing_account_id) return { accountId: null };
  const account = await loadAccount(admin, input.billing_account_id);
  return account ? { accountId: account.id } : { error: "That account no longer exists", status: 400 };
}

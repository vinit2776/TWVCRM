/**
 * Deposit money we have received that still sits on a proposal: no contract
 * records it yet, so the customer's pool (get_deposit_available_balance) can't
 * see it. It counts against what is still to collect, but it is not spendable
 * pool money until a contract takes it over.
 */
import { CONTRACT_PRE_ACTIVATION_STATUSES } from "@/lib/constants";

export interface HeldDepositContract {
  id: string;
  status: string;
  proposal_id: string | null;
  deposit_payment_status: string | null;
}

export interface HeldDepositProposal {
  id: string;
  proposal_number: string;
  security_deposit_amount: number | string | null;
  deposit_payment_status: string | null;
  deposit_payment_amount: number | string | null;
  deposit_claimed_by_contract_id: string | null;
}

export interface HeldDeposit {
  proposal_id: string;
  proposal_number: string;
  /** The contract this money is for. */
  contract_id: string;
  amount: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function proposalHeldDeposits(i: {
  contracts: HeldDepositContract[];
  proposals: HeldDepositProposal[];
  paidParts: { proposal_id: string; amount: number | string; paid_amount: number | string | null }[];
  /** Proposals whose part payments have been returned to the customer. */
  refundedProposalIds: Set<string>;
}): HeldDeposit[] {
  const preActivation = CONTRACT_PRE_ACTIVATION_STATUSES as readonly string[];
  const mayHold = [...preActivation, "active", "renewal_in_progress"];
  const out: HeldDeposit[] = [];

  for (const p of i.proposals) {
    const sharing = i.contracts.filter((c) => c.proposal_id === p.id);
    if (sharing.length === 0 || i.refundedProposalIds.has(p.id)) continue;
    // Already on a contract, so already in the pool.
    if (sharing.some((c) => c.deposit_payment_status === "paid")) continue;

    // Either a contract activated on part payments holds the claim, or nothing
    // from this proposal has been activated yet. Anything else (renewed,
    // expired, terminated) had its deposit settled outside this proposal, and
    // counting it again would double it.
    const holder = p.deposit_claimed_by_contract_id
      ? sharing.find((c) => c.id === p.deposit_claimed_by_contract_id && mayHold.includes(c.status))
      : sharing.every((c) => preActivation.includes(c.status)) ? sharing[sharing.length - 1] : undefined;
    if (!holder) continue;

    const parts = i.paidParts
      .filter((r) => r.proposal_id === p.id)
      .reduce((sum, r) => sum + Number(r.paid_amount ?? r.amount), 0);
    const amount = r2(
      parts > 0
        ? parts
        : p.deposit_payment_status === "paid"
          ? Number(p.deposit_payment_amount ?? p.security_deposit_amount ?? 0)
          : 0,
    );
    if (amount > 0) out.push({ proposal_id: p.id, proposal_number: p.proposal_number, contract_id: holder.id, amount });
  }
  return out;
}

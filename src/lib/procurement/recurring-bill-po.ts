/**
 * A goods PO raised for a request that names a recurring-bill account (phone, internet,
 * rent) has nothing to receive: the bill itself is the proof the service was supplied.
 * Such a PO skips the delivery step and takes its invoice straight from "ordered".
 * Every other goods PO still needs a recorded delivery.
 */
export function poSkipsDelivery(input: {
  poType: string | null | undefined;
  requestBillingAccountId: string | null | undefined;
}): boolean {
  return input.poType !== "service" && !!input.requestBillingAccountId;
}

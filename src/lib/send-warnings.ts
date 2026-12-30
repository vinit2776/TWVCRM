/**
 * Plain-words problems from a proforma / tax invoice send, shown to the staff
 * member who pressed Send. A send can half-work (the email goes but Razorpay
 * refuses the payment link, or the reverse), and must never read as a clean one.
 */
export interface SendFacts {
  /** An email was attempted, i.e. there was at least one address. */
  emailAttempted: boolean;
  emailError: string | null;
  /** Why no payment link was made. Null when there is one, or Razorpay is switched off. */
  linkError: string | null;
  /** A payment link was made in this send, so Razorpay messages the customer itself. */
  linkMadeNow: boolean;
}

const brief = (s: string) => {
  const oneLine = s.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine;
};

export function sendWarnings(f: SendFacts): string[] {
  const out: string[] = [];
  if (f.emailError) {
    out.push(
      `The email was not sent (${brief(f.emailError)}). ` +
        (f.linkMadeNow
          ? "Razorpay was asked to send the customer its own payment link message. Send again so they get the invoice."
          : "Send it again once this is fixed."),
    );
  }
  if (f.linkError) {
    out.push(
      (f.emailAttempted && !f.emailError
        ? "The email went without a payment link, because Razorpay didn't make one "
        : "No payment link was made by Razorpay ") +
        `(${brief(f.linkError)}). Check the customer's phone and email, then send again.`,
    );
  }
  return out;
}

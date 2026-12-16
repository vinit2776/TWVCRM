/**
 * Plain-words description of what each AMC button does. One source for the
 * "what happens" block in the forms, the receipt toast after saving, and the
 * "Every button" help page, so they cannot drift apart.
 *
 * Only state facts that are true in the code. Where something has not been
 * checked, say so (undo: "unknown") rather than guess.
 */
export type ActionKey = "report" | "visit" | "fixReport" | "breakdown" | "vendorReport" | "decide" | "repairBill";

export interface ActionInfo {
  key: ActionKey;
  button: string;
  starts: string;
  goesTo: string;
  changes: string;
  untouched: string;
  message: string;
  undo: string;
  /** Short line shown after saving, with the place it can be found. */
  receipt: string;
}

export const AMC_ACTIONS: Record<ActionKey, ActionInfo> = {
  report: {
    key: "report",
    button: "Upload service report",
    starts: "Records the visit and the vendor's report in one step.",
    goesTo: "The contract's visit list and its cycle list.",
    changes: "The contract's visit count goes up by one. When every visit due in the cycle has its report, that cycle's invoice can be uploaded. A cycle with one visit unlocks at once.",
    untouched: "No payment is made. Breakdowns are not affected.",
    message: "No message is sent. The next person finds it on the contract.",
    undo: "Use Fix this report on the cycle to change the file, date or notes until its invoice is approved. An admin can void a visit logged by mistake.",
    receipt: "Visit and report saved.",
  },
  visit: {
    key: "visit",
    button: "Log scheduled visit",
    starts: "Adds a scheduled visit or support call to this contract's visit count.",
    goesTo: "The contract's visit list.",
    changes: "The visits-used count.",
    untouched: "The service report, any invoice and any payment. It is not a breakdown.",
    message: "No message is sent.",
    undo: "Not checked yet.",
    receipt: "Visit logged.",
  },
  fixReport: {
    key: "fixReport",
    button: "Fix this report",
    starts: "Changes the file, visit date or notes of a saved service report.",
    goesTo: "The same cycle on the contract. The old file is kept in storage.",
    changes: "Only the report. The cycle number never changes.",
    untouched: "The invoice and any payment.",
    message: "If the cycle's invoice is waiting for approval and the file changes, the approvers get a notification. Otherwise no message.",
    undo: "You can fix it again until the invoice is approved. After that an admin must un-approve the invoice first.",
    receipt: "Service report updated.",
  },
  breakdown: {
    key: "breakdown",
    button: "Report a breakdown",
    starts: "Opens a breakdown on this contract. It waits for the vendor's report.",
    goesTo: "The contract's breakdown list, with an open chip on the AMC list.",
    changes: "Nothing else. The scheduled service report is not touched.",
    untouched: "No payment and no bill.",
    message: "No message is sent.",
    undo: "An admin can void it.",
    receipt: "Breakdown raised. Upload the vendor's report once they have attended.",
  },
  vendorReport: {
    key: "vendorReport",
    button: "Save vendor's breakdown report",
    starts: "Saves the job card and the answer to whether the AMC covers it.",
    goesTo: "Covered: closed. Not sure: waits for the office admin. Not covered: waits for a separate repair bill.",
    changes: "The breakdown moves to its next step.",
    untouched: "The scheduled service report and cycle payments.",
    message: "Not sure or Not covered: the office admin gets a notification. Covered: no message.",
    undo: "The report cannot be edited. An admin or manager can change the cover answer until a repair bill exists.",
    receipt: "Report saved.",
  },
  decide: {
    key: "decide",
    button: "Decide cover",
    starts: "Settles whether the AMC covers this breakdown.",
    goesTo: "Covered: closed. Not covered: waits for a separate repair bill.",
    changes: "The breakdown moves to its next step.",
    untouched: "The scheduled service report and cycle payments.",
    message: "Not covered: the office admin gets a notification, unless they are the one deciding. Covered: no message.",
    undo: "An admin or manager can change the answer until a repair bill exists.",
    receipt: "Decision saved.",
  },
  repairBill: {
    key: "repairBill",
    button: "Upload repair bill",
    starts: "Creates a separate vendor bill for this breakdown.",
    goesTo: "Procurement approval, then Accounts for payment.",
    changes: "A new bill is created and linked to the breakdown.",
    untouched: "The AMC cycle invoices and the scheduled service report.",
    message: "The people who approve procurement bills get a notification.",
    undo: "Only an admin can undo it, one step at a time: reverse the payment, then un-approve, then withdraw the bill. A withdrawn repair bill frees the breakdown for a new one. A payment whose TDS is already on a challan, or a closed cycle, blocks this until an admin sorts that first.",
    receipt: "Repair bill created. It now waits for approval.",
  },
};

export const ACTION_ORDER: ActionKey[] = ["report", "visit", "fixReport", "breakdown", "vendorReport", "decide", "repairBill"];

/** One or two sentences for a hover tip: what pressing it does, where it goes, who hears about it. */
export function tipText(key: ActionKey): string {
  const a = AMC_ACTIONS[key];
  return `${a.starts} ${a.goesTo} ${a.message}`;
}

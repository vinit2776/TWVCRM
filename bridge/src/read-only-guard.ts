/**
 * The bridge is read-only: it may only ask Tally to EXPORT data.
 * Every request to Tally passes through here; anything that is not an
 * Export (Import Data, Create/Alter/Delete actions) is refused before it
 * leaves this machine.
 */
export function assertReadOnlyRequest(xml: string): void {
  const isExport = /<TALLYREQUEST>\s*Export\s*<\/TALLYREQUEST>/i.test(xml);
  const writes = /<TALLYREQUEST>\s*Import/i.test(xml) || /<IMPORTDATA[\s>]/i.test(xml) || /\bACTION\s*=\s*"(Create|Alter|Delete|Cancel)"/i.test(xml);
  if (!isExport || writes) {
    throw new Error("Blocked: the bridge is read-only and will not write to Tally");
  }
}

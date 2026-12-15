import assert from "node:assert";
import { assertReadOnlyRequest } from "./read-only-guard";

const ok = (x: string) => assert.doesNotThrow(() => assertReadOnlyRequest(x));
const blocked = (x: string) => assert.throws(() => assertReadOnlyRequest(x), /read-only/);

ok("<ENVELOPE><HEADER><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE></HEADER></ENVELOPE>");
ok("<TALLYREQUEST> Export </TALLYREQUEST>");
blocked("<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><IMPORTDATA></IMPORTDATA></ENVELOPE>");
blocked("<TALLYREQUEST>import data</TALLYREQUEST>");
blocked("<TALLYREQUEST>Export</TALLYREQUEST><IMPORTDATA>x</IMPORTDATA>");
blocked('<TALLYREQUEST>Export</TALLYREQUEST><VOUCHER ACTION="Create"/>');
blocked('<TALLYREQUEST>Export</TALLYREQUEST><LEDGER ACTION="Delete"/>');
blocked("<ENVELOPE></ENVELOPE>");
console.log("read-only guard: all assertions passed");

/**
 * Unit test for the snapshot parsers — no Tally needed.
 *   npx ts-node src/test-voucher-parse.ts
 */
import assert from "assert";
import { classifyVoucherKind, extractAgainstRefs, extractPartyAmount } from "./voucher-parse";

assert.equal(classifyVoucherKind("SDIPL-REG"), "sales");
assert.equal(classifyVoucherKind("SDIPL-UNREG"), "sales");
assert.equal(classifyVoucherKind("Sales"), "sales");
assert.equal(classifyVoucherKind("Receipt"), "receipt");
assert.equal(classifyVoucherKind("CREDIT NOTE-REG"), "credit_note");
assert.equal(classifyVoucherKind("Payment"), null);
assert.equal(classifyVoucherKind("Journal"), null);

const receipt = `<VOUCHER>
  <ALLLEDGERENTRIES.LIST>
    <BILLALLOCATIONS.LIST>      </BILLALLOCATIONS.LIST>
  </ALLLEDGERENTRIES.LIST>
  <ALLLEDGERENTRIES.LIST>
    <BILLALLOCATIONS.LIST>
      <NAME>SD/A/26-27/548</NAME>
      <BILLCREDITPERIOD JD="46358" P="5 Days">5 Days</BILLCREDITPERIOD>
      <BILLTYPE>Agst Ref</BILLTYPE>
      <AMOUNT>22591.00</AMOUNT>
    </BILLALLOCATIONS.LIST>
    <BILLALLOCATIONS.LIST>
      <NAME>SD/A/26-27/549</NAME>
      <BILLTYPE>Agst Ref</BILLTYPE>
    </BILLALLOCATIONS.LIST>
    <BILLALLOCATIONS.LIST>
      <NAME>SD/A/26-27/548</NAME>
      <BILLTYPE>Agst Ref</BILLTYPE>
    </BILLALLOCATIONS.LIST>
  </ALLLEDGERENTRIES.LIST>
</VOUCHER>`;
assert.deepEqual(extractAgainstRefs(receipt), ["SD/A/26-27/548", "SD/A/26-27/549"]);

const advance = `<VOUCHER><BILLALLOCATIONS.LIST><NAME>ADV-1</NAME><BILLTYPE>New Ref</BILLTYPE></BILLALLOCATIONS.LIST></VOUCHER>`;
assert.deepEqual(extractAgainstRefs(advance), []);
assert.deepEqual(extractAgainstRefs("<VOUCHER/>"), []);

const sale = `<VOUCHER><ALLLEDGERENTRIES.LIST><LEDGERNAME>Novo Nordisk  India Private Limited</LEDGERNAME><AMOUNT>-2832.00</AMOUNT><BILLALLOCATIONS.LIST><AMOUNT>-2832.00</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>Rent The Workvilla 18%</LEDGERNAME><AMOUNT>2400.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`;
assert.equal(extractPartyAmount(sale, "Novo Nordisk India Private Limited"), 2832);
assert.equal(extractPartyAmount(sale, "Someone Else"), null);
assert.equal(extractPartyAmount(sale, null), null);

console.log("voucher-parse: all assertions passed");

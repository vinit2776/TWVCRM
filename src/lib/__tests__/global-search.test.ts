import { describe, expect, it } from "vitest";
import { cleanSearchTerm, pickContractNumber, searchSectionsFor, searchWords } from "@/lib/global-search";

describe("searchSectionsFor", () => {
  it("gives admin every section", () => {
    expect(searchSectionsFor("admin")).toHaveLength(7);
  });
  it("keeps invoices away from roles without those pages", () => {
    const fms = searchSectionsFor("fms");
    expect(fms).toEqual(["leads", "contracts", "bookings"]);
  });
  it("gives office admin deposits for the Tally Inbox", () => {
    expect(searchSectionsFor("office_admin")).toContain("deposits");
  });
  it("gives nothing without a role", () => {
    expect(searchSectionsFor(undefined)).toEqual([]);
  });
});

describe("search terms", () => {
  it("strips filter syntax", () => {
    expect(cleanSearchTerm("a,b)%_c")).toBe("a b c");
  });
  it("splits a full name but keeps a phone number whole", () => {
    expect(searchWords("Rajesh Prasath")).toEqual(["Rajesh", "Prasath"]);
    expect(searchWords("98765 43210")).toEqual(["98765 43210"]);
  });
});

describe("pickContractNumber", () => {
  it("prefers the active contract over a cancelled one", () => {
    expect(pickContractNumber([
      { contract_number: "TWV-C-1", status: "cancelled" },
      { contract_number: "TWV-C-2", status: "active" },
    ])).toBe("TWV-C-2");
  });
  it("accepts a single object or nothing", () => {
    expect(pickContractNumber({ contract_number: "TWV-C-3" })).toBe("TWV-C-3");
    expect(pickContractNumber([])).toBeNull();
  });
});

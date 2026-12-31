"use client";

import { useState } from "react";
import { BookingCashCard } from "./booking-cash";
import { LedgerBook } from "./ledger";
import { PettySearch } from "./history";

/** The signed-in person's cash book: what they were given, what they spent, and the balance. */
export function MyCash() {
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  return (
    <div className="space-y-4">
      <PettySearch scope="mine" version={version} onChanged={bump} />
      <BookingCashCard onChanged={bump} />
      <LedgerBook version={version} onChanged={bump} />
    </div>
  );
}

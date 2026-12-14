"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";

/** Shown to admins until every pre-approval names an account. Others get a 403 and see nothing. */
export function UnmappedPreapprovalsNotice() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    fetch("/api/procurement/pre-approvals")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setCount(j?.data?.length ?? 0))
      .catch(() => {});
  }, []);
  if (count === 0) return null;
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-start gap-3">
      <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
      <p>
        {count} {count === 1 ? "pre-approval needs" : "pre-approvals need"} an account number before it can auto-approve again.{" "}
        <Link href="/procurement/pre-approvals" className="font-medium underline">Map now</Link>
      </p>
    </div>
  );
}

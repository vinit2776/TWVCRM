import { visitsPerCycle } from "@/lib/procurement/amc-visit-reports";

interface Props {
  /** Payment cycles in the contract (how often the vendor bills). */
  cycles: number;
  /** Service visits the contract covers (how often the vendor comes). Null when unlimited. */
  visits: number | null;
  /** "half-year", "month" and so on. */
  unit: string;
}

/**
 * Says in plain words how the two numbers fit: payments and visits are set separately, and one
 * visit report opens a payment's invoice.
 */
export function AmcCycleVisitSummary({ cycles, visits, unit }: Props) {
  if (!cycles || cycles < 1) return null;
  if (visits == null) {
    return (
      <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        {cycles} payment{cycles > 1 ? "s" : ""}, unlimited visits. Each {unit}&apos;s invoice opens after one report.
      </p>
    );
  }
  const per = visitsPerCycle(cycles, visits);
  const empty = per.filter((n) => n === 0).length;
  const most = Math.max(...per);
  return (
    <div className="rounded-md border border-blue-200 bg-blue-50/60 px-3 py-2 space-y-1.5">
      <p className="text-sm font-medium text-blue-900">{cycles} payment{cycles > 1 ? "s" : ""}, {visits} visit{visits === 1 ? "" : "s"}.</p>
      <p className="text-xs text-blue-800/80">
        {empty > 0
          ? `${empty} of the ${cycles} ${unit}s have no visit in them. Those still need one report to be paid.`
          : `Up to ${most} visit${most > 1 ? "s" : ""} in each ${unit}. A ${unit}'s invoice can be uploaded after any one visit report in it. Every visit still gets its own report.`}
      </p>
      {cycles <= 12 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {per.map((n, i) => (
            <span key={i} className="rounded border bg-background px-2 py-1 text-[11px] text-muted-foreground">
              {unit.charAt(0).toUpperCase() + unit.slice(1)} {i + 1}: {n === 0 ? "no visit" : `${n} visit${n > 1 ? "s" : ""}`}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

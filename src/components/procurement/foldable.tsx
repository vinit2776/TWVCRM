import { ChevronRight } from "lucide-react";

/** Shows its children as they are, or tucked behind a one-line heading when `fold` is set. */
export function Foldable({ fold, title, children }: { fold: boolean; title: string; children: React.ReactNode }) {
  if (!fold) return <>{children}</>;
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm font-medium shadow-sm">
        <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" />
        {title}
      </summary>
      <div className="mt-3 space-y-6">{children}</div>
    </details>
  );
}

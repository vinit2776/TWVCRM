import { X } from "lucide-react";

/** Shown when a search result has narrowed a list. The one search box is at the top of the page. */
export function ShowingOnly({ term, onClear }: { term: string; onClear: () => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs text-teal-900">
      Showing only: {term}
      <button type="button" onClick={onClear} aria-label="Clear and show the full list" className="inline-flex items-center gap-0.5 rounded-full px-1 font-medium hover:bg-teal-100">
        <X className="h-3 w-3" aria-hidden /> Clear
      </button>
    </span>
  );
}

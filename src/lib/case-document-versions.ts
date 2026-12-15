/**
 * A replaced case document is kept: each new file points at the one before it
 * (documents.parent_document_id), so earlier versions stay viewable.
 */
import { CASE_DOCUMENT_REVIEW_ROLES } from "@/lib/constants";

export const MAX_DOCUMENT_VERSIONS = 50;

export interface DocumentVersionRow {
  id: string;
  parent_document_id: string | null;
  version: number | null;
}

/** Newest first. Stops at a missing parent, a loop, or the cap. */
export async function documentVersionChain<T extends DocumentVersionRow>(
  currentId: string,
  read: (id: string) => Promise<T | null>,
): Promise<T[]> {
  const chain: T[] = [];
  const seen = new Set<string>();
  let next: string | null = currentId;
  while (next && !seen.has(next) && chain.length < MAX_DOCUMENT_VERSIONS) {
    seen.add(next);
    const row: T | null = await read(next);
    if (!row) break;
    chain.push(row);
    next = row.parent_document_id;
  }
  return chain;
}

/** Replacing an approved file undoes a decision, so it takes someone who can make one. */
export function mayUploadToSlot(status: string, role: string | null | undefined): boolean {
  return status !== "approved" || (!!role && (CASE_DOCUMENT_REVIEW_ROLES as readonly string[]).includes(role));
}

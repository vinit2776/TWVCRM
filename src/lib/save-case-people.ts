import { toast } from "sonner";
import type { CasePersonInput } from "@/lib/validations";

/**
 * Saves the people list after its case has been saved. The case is already
 * stored, so a failure here is reported and never undoes or blocks it.
 */
export async function saveCasePeople(caseId: string, people: CasePersonInput[] | undefined): Promise<void> {
  if (!people) return;
  const named = people.filter((p) => p.full_name.trim());
  try {
    const res = await fetch(`/api/cases/${caseId}/people`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ people: named }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast.warning(`Case saved, but the people list was not: ${err.error ?? "try again from Edit"}`);
    }
  } catch {
    toast.warning("Case saved, but the people list was not. Try again from Edit.");
  }
}

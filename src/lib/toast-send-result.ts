import { toast } from "sonner";

/** Success toast for a clean send; a warning that stays up longer when part of it failed. */
export function toastSendResult(warnings: string[] | null | undefined, success: string) {
  if (warnings && warnings.length > 0) {
    toast.warning("This send had a problem", { description: warnings.join(" "), duration: 20000 });
  } else {
    toast.success(success);
  }
}

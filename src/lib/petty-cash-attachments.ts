// Rules for petty cash bills / proof of payment. Pure so the permission logic can be
// unit-tested; the routes and UI both call these.

export const PC_ATTACHMENT_KINDS = ["receipt", "payment_proof", "other"] as const;
export type PcAttachmentKind = (typeof PC_ATTACHMENT_KINDS)[number];

export const PC_ATTACHMENT_MAX_FILES = 5;
export const PC_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
// A bill only has to be readable, so photos are kept much smaller than the app-wide 2048px default.
export const PC_IMAGE_MAX_DIMENSION = 1600;
export const PC_IMAGE_QUALITY = 72;

const MANAGE_ANY_ROLES = ["admin", "accounts"];

export function canManageAnyAttachment(role: string): boolean {
  return MANAGE_ANY_ROLES.includes(role);
}

/** A file can be removed by accounts/admin, or by whoever uploaded it while the record is still open. */
export function canRemoveAttachment(
  role: string,
  userId: string,
  attachment: { uploaded_by: string },
  recordLocked: boolean,
): boolean {
  if (canManageAnyAttachment(role)) return true;
  return attachment.uploaded_by === userId && !recordLocked;
}

/** Keep the original name readable but safe as a storage path segment. */
export function safeFileName(name: string): string {
  const cleaned = name.normalize("NFKD").replace(/[^\w.\- ]+/g, "").trim().replace(/\s+/g, "-");
  return (cleaned || "file").slice(0, 80);
}

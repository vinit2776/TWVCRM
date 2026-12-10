// Who may write contracts and proposals. The routes write with the service role,
// so these lists are the only check; screens use them to hide the same actions.

const has = (roles: readonly string[], role: string | null | undefined) => !!role && roles.includes(role);

/** Create, edit, change status, delete a draft, email. */
export const CONTRACT_MANAGE_ROLES: readonly string[] = ["admin", "manager", "sales_rep"];
/** Billing mode and customer PO number are finance details. */
export const CONTRACT_BILLING_FIELD_ROLES: readonly string[] = [...CONTRACT_MANAGE_ROLES, "accounts"];
/** The printer Department ID is set by whoever looks after vouchers and devices. */
export const CONTRACT_DEPARTMENT_ID_ROLES: readonly string[] = [
  ...CONTRACT_BILLING_FIELD_ROLES, "office_admin", "floor_manager", "it_manager", "it_technician",
];
/** Create, edit, accept, zero-deposit waiver. */
export const PROPOSAL_MANAGE_ROLES: readonly string[] = ["admin", "manager", "sales_rep", "coordinator"];
/** Email, payment links, first invoice: accounts chases money too. */
export const PROPOSAL_SEND_ROLES: readonly string[] = [...PROPOSAL_MANAGE_ROLES, "accounts"];

/** Contacts, KYC documents, space allocation: contract paperwork, which accounts also keeps. */
export const CONTRACT_PAPERWORK_ROLES: readonly string[] = [...CONTRACT_MANAGE_ROLES, "accounts"];
/** People, members, seat occupants and WiFi vouchers: whoever sets up and looks after people on site. */
export const CONTRACT_ACCESS_ROLES: readonly string[] = [
  ...CONTRACT_MANAGE_ROLES, "floor_manager", "office_admin", "coordinator", "it_manager", "it_technician",
];

export const canManageContracts = (role: string | null | undefined) => has(CONTRACT_MANAGE_ROLES, role);
export const canEditContractBillingFields = (role: string | null | undefined) => has(CONTRACT_BILLING_FIELD_ROLES, role);
export const canEditContractDepartmentId = (role: string | null | undefined) => has(CONTRACT_DEPARTMENT_ID_ROLES, role);
export const canManageContractPaperwork = (role: string | null | undefined) => has(CONTRACT_PAPERWORK_ROLES, role);
export const canManageContractAccess = (role: string | null | undefined) => has(CONTRACT_ACCESS_ROLES, role);
export const canManageProposals = (role: string | null | undefined) => has(PROPOSAL_MANAGE_ROLES, role);
export const canSendProposals = (role: string | null | undefined) => has(PROPOSAL_SEND_ROLES, role);

/** Whether this role may write every one of these contract columns in one edit. */
export function canEditContractFields(role: string | null | undefined, fields: readonly string[]): boolean {
  return fields.every((field) => {
    if (field === "billing_mode" || field === "po_number") return canEditContractBillingFields(role);
    if (field === "department_id") return canEditContractDepartmentId(role);
    return canManageContracts(role);
  });
}

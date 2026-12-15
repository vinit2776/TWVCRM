import { redirect } from "next/navigation";

// Staff are now enrolled from each door's own page; the Employees list is the overview.
export default function StaffEnrollmentIndex() {
  redirect("/admin/employees");
}

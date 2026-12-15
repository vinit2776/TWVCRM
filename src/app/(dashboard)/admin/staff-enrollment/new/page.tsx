import { redirect } from "next/navigation";

// Enrollment now starts from a door: open the door and press Enroll a person.
export default function NewStaffEnrollment() {
  redirect("/admin/cosec-devices");
}

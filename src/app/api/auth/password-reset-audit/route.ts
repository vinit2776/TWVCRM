import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";

/** Records that the signed-in user changed their own password from a reset link. */
export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: dbUser } = await supabase
    .from("users")
    .select("id")
    .eq("auth_id", user.id)
    .single();

  if (!dbUser) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  await logAudit(supabase, {
    entityType: "user",
    entityId: dbUser.id,
    action: "update",
    performedBy: dbUser.id,
    changes: { password: { old: "***", new: "***" } },
  });

  return NextResponse.json({ message: "Password change logged" });
}

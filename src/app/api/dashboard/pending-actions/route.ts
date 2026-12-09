import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { loadWaitingForMe } from "@/lib/waiting-for-me";

export interface PendingActionItem {
  module: string;
  title: string;
  subtitle: string;
  link: string;
  created_at: string;
  id: string;
}

/**
 * GET /api/dashboard/pending-actions
 *
 * The dashboard card's list. It reads the same "waiting for me" lookup as the
 * header button and sidebar, so the card can't drift from them (it used to
 * query tables that don't exist and drop vendor bills and material requests).
 */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ data: [] });

  const { data: dbUser } = await supabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();

  if (!dbUser || !["admin", "manager"].includes(dbUser.role)) {
    return NextResponse.json({ data: [] });
  }

  const { items } = await loadWaitingForMe(createAdminClient(), dbUser);
  const data: PendingActionItem[] = items.map((i) => ({
    module: i.label,
    title: i.title,
    subtitle: i.subtitle,
    link: i.link,
    created_at: i.created_at,
    id: i.id,
  }));
  return NextResponse.json({ data });
}

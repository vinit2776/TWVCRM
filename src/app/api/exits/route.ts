import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { exitsWaitingOn, loadOpenExits } from "@/lib/exit-tasks-server";

const VIEW_ROLES = ["admin", "manager", "sales_rep", "floor_manager", "accounts"];

/**
 * GET /api/exits — every exit in progress, the step(s) open now, who they wait
 * on and for how long. `?count=mine` returns only how many wait on the caller,
 * for the sidebar.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!me || !VIEW_ROLES.includes(me.role)) {
    return request.nextUrl.searchParams.get("count") ? NextResponse.json({ mine: 0 }) : NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const tasks = await loadOpenExits(createAdminClient());
    const mine = exitsWaitingOn(tasks, me.role, me.id);
    if (request.nextUrl.searchParams.get("count") === "mine") return NextResponse.json({ mine: mine.length });
    return NextResponse.json({ data: { items: tasks, mine: mine.map((t) => t.exitId), role: me.role } });
  } catch (err) {
    console.error("[exits] list failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Couldn't load the exits" }, { status: 500 });
  }
}

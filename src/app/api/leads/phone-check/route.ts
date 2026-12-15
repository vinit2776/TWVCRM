import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { findLeadByPhone } from "@/lib/lead-duplicate";

/**
 * GET /api/leads/phone-check?number=...
 * The New Lead form's first step: is this number already a lead? Returns { match } or { match: null }.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const number = new URL(request.url).searchParams.get("number") ?? "";
  try {
    const match = await findLeadByPhone(supabase, [number]);
    return NextResponse.json({ match });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

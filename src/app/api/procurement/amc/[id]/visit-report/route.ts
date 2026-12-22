import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { canRecordServiceReport } from "@/lib/procurement/amc-access";
import { recordVisitReport } from "@/lib/procurement/amc-visit-report-server";

const schema = z.object({
  event_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Visit date is required"),
  report_file_url: z.string().url("The report file is required"),
  asset_id: z.string().uuid().nullish(),
  technician_name: z.string().trim().max(120).nullish(),
  notes: z.string().trim().max(2000).nullish(),
});

/**
 * POST /api/procurement/amc/[id]/visit-report
 * One upload that records the visit and its report. The visit counts straight away. The
 * cycle's invoice unlocks once every visit due in that cycle has a report.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: poId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!canRecordServiceReport(dbUser.role)) {
    return NextResponse.json({ error: "Your role can't record service reports" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;

  const result = await recordVisitReport(supabase, dbUser.id, poId, input);
  if ("response" in result) return result.response;
  return NextResponse.json({ data: result.data }, { status: 201 });
}

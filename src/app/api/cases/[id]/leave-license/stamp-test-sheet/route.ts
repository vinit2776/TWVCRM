import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import {
  DEFAULT_STAMP_START_MM, MAX_STAMP_START_MM, MIN_STAMP_START_MM, STAMP_PAPER_SIZES, generateStampTestSheet,
} from "@/lib/stamp-paper";

const querySchema = z.object({
  paper: z.enum(STAMP_PAPER_SIZES).default("a4"),
  start: z.coerce.number().min(MIN_STAMP_START_MM).max(MAX_STAMP_START_MM).default(DEFAULT_STAMP_START_MM),
});

/** GET: the alignment sheet for stamp-paper printing. Carries no case data. */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Invalid paper size or start position" }, { status: 400 });

  const pdf = generateStampTestSheet({ paper: parsed.data.paper, startMm: parsed.data.start });
  return new NextResponse(new Uint8Array(pdf.output("arraybuffer")), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="stamp-paper-test-sheet.pdf"' },
  });
}

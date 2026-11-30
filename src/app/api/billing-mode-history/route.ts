import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";

/**
 * GET /api/billing-mode-history?entity_type=aggregator|contract|case&entity_id=<uuid>
 *
 * Who changed the invoice-type setting (Proforma First / GST Direct) on an aggregator,
 * contract or case, when, and from what to what. Read from audit_trail, which already
 * records billing_mode changes on all three. Read-only, staff only.
 * (/api/audit-logs is admin-only; the people who set this need to see its history too.)
 */
const ENTITY_TYPES = ["aggregator", "contract", "case"] as const;
const ALLOWED_ROLES = ["admin", "manager", "accounts", "sales_rep", "coordinator"];
const MODES = ["proforma_first", "gst_direct"];

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: me } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (!me || !ALLOWED_ROLES.includes(me.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const entityType = searchParams.get("entity_type");
  const entityId = searchParams.get("entity_id");
  if (!entityType || !(ENTITY_TYPES as readonly string[]).includes(entityType) || !entityId || !/^[0-9a-f-]{36}$/i.test(entityId)) {
    return NextResponse.json({ error: "entity_type and entity_id are required" }, { status: 400 });
  }

  // Service client: users (the person's name) is not readable by every role under RLS.
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("audit_trail")
    .select("id, action, changes, created_at, performer:users!audit_trail_performed_by_fkey(full_name)")
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .in("action", ["create", "update"])
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const entries: { id: string; at: string; by: string | null; from: string | null; to: string }[] = [];
  for (const row of data ?? []) {
    const ch = (row.changes ?? {}) as Record<string, { old?: unknown; new?: unknown } | undefined>;
    const performer = row.performer as unknown as { full_name?: string } | { full_name?: string }[] | null;
    const by = (Array.isArray(performer) ? performer[0]?.full_name : performer?.full_name) ?? null;
    if (row.action === "update" && ch.billing_mode) {
      const to = ch.billing_mode.new, from = ch.billing_mode.old;
      if (typeof to === "string" && MODES.includes(to)) {
        entries.push({ id: row.id, at: row.created_at, by, from: typeof from === "string" && MODES.includes(from) ? from : null, to });
      }
    } else if (row.action === "create") {
      const rec = ch.record?.new as Record<string, unknown> | undefined;
      const to = rec?.billing_mode;
      if (typeof to === "string" && MODES.includes(to)) entries.push({ id: row.id, at: row.created_at, by, from: null, to });
    }
  }
  return NextResponse.json({ data: entries });
}

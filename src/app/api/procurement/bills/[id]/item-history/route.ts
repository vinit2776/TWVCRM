import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { DEAD_BILL_STATUSES, isDeadBillStatus } from "@/lib/constants";
import { poKind } from "@/lib/procurement/po-type";
import {
  buildLineHistory,
  windowStartIso,
  type ConsumptionRow,
  type LineHistory,
  type PastPurchase,
} from "@/lib/procurement/item-history";

/**
 * GET /api/procurement/bills/[id]/item-history
 *
 * For each line on the bill's PO: what the same item cost before, from whom,
 * and (goods only) how much of it is used each month. Read-only.
 * Same roles as the bill's chain route.
 */

const MAX_PURCHASES_PER_LINE = 15;

type Rel<T> = T | T[] | null;
const one = <T,>(v: Rel<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);

type PoRel = {
  id: string;
  po_number: string;
  status: string;
  created_at: string;
  vendor_id: string;
  vendor: Rel<{ name: string }>;
};

type PastLineRow = {
  item_id: string | null;
  item_name: string;
  quantity_ordered: number;
  unit: string;
  unit_price: number | null;
  purchase_orders: Rel<PoRel>;
};

const PAST_SELECT =
  "item_id, item_name, quantity_ordered, unit, unit_price, " +
  "purchase_orders!inner(id, po_number, status, created_at, vendor_id, vendor:procurement_vendors(name))";

/** Escape `%`, `_` and `\` so a typed item name is matched literally by ilike. */
const likeLiteral = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!["admin", "manager", "office_admin", "coordinator", "accounts"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const { data: bill } = await supabase.from("vendor_bills").select("id, po_id").eq("id", id).single();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (!bill.po_id) return NextResponse.json({ lines: [], consumption_available: false });

  const { data: po } = await supabase
    .from("purchase_orders")
    .select("id, po_type, amc_start_date, purchase_requests(department, expenditure_type), purchase_order_items(id, item_id, item_name, quantity_ordered, unit, unit_price)")
    .eq("id", bill.po_id)
    .single();
  if (!po) return NextResponse.json({ lines: [], consumption_available: false });

  const items = (po.purchase_order_items ?? []) as {
    id: string; item_id: string | null; item_name: string; quantity_ordered: number; unit: string; unit_price: number | null;
  }[];
  // Service / AMC orders have a fee, not a stock item: price history only.
  const isGoods = poKind(po as unknown as Parameters<typeof poKind>[0]) === "goods";

  const now = new Date();
  const catalogueIds = [...new Set(items.map((i) => i.item_id).filter((v): v is string => !!v))];

  // ── Past purchases ──────────────────────────────────────────────────────
  const pastByCatalogue = catalogueIds.length
    ? await supabase
        .from("purchase_order_items")
        .select(PAST_SELECT)
        .in("item_id", catalogueIds)
        .neq("po_id", po.id)
        .neq("purchase_orders.status", "cancelled")
        .not("unit_price", "is", null)
        .order("created_at", { ascending: false })
        .limit(400)
    : { data: [] as unknown[], error: null };
  if (pastByCatalogue.error) return NextResponse.json({ error: pastByCatalogue.error.message }, { status: 500 });

  const nameLines = items.filter((i) => !i.item_id && i.item_name.trim());
  const pastByName = await Promise.all(
    nameLines.map((i) =>
      supabase
        .from("purchase_order_items")
        .select(PAST_SELECT)
        .ilike("item_name", likeLiteral(i.item_name.trim()))
        .neq("po_id", po.id)
        .neq("purchase_orders.status", "cancelled")
        .not("unit_price", "is", null)
        .order("created_at", { ascending: false })
        .limit(50),
    ),
  );

  const catalogueRows = (pastByCatalogue.data ?? []) as unknown as PastLineRow[];
  const nameRows = pastByName.map((r) => (r.data ?? []) as unknown as PastLineRow[]);

  // ── Bills on those POs: drop POs whose bills were all rejected/withdrawn ─
  const poIds = [
    ...new Set(
      [...catalogueRows, ...nameRows.flat()].map((r) => one(r.purchase_orders)?.id).filter((v): v is string => !!v),
    ),
  ];
  const billsByPo = new Map<string, { bill_number: string; approval_status: string | null }[]>();
  if (poIds.length) {
    const { data: bills } = await supabase
      .from("vendor_bills")
      .select("po_id, bill_number, approval_status")
      .in("po_id", poIds);
    for (const b of (bills ?? []) as { po_id: string; bill_number: string; approval_status: string | null }[]) {
      billsByPo.set(b.po_id, [...(billsByPo.get(b.po_id) ?? []), b]);
    }
  }
  const poStands = (poId: string) => {
    const bills = billsByPo.get(poId) ?? [];
    return bills.length === 0 || bills.some((b) => !isDeadBillStatus(b.approval_status));
  };
  const liveBillNumber = (poId: string) =>
    (billsByPo.get(poId) ?? []).find((b) => !isDeadBillStatus(b.approval_status))?.bill_number ?? null;

  const toPurchase = (r: PastLineRow, nameMatch: boolean): PastPurchase | null => {
    const p = one(r.purchase_orders);
    if (!p || r.unit_price == null || !poStands(p.id)) return null;
    return {
      po_id: p.id,
      po_number: p.po_number,
      bill_number: liveBillNumber(p.id),
      date: p.created_at,
      vendor_id: p.vendor_id,
      vendor_name: one(p.vendor)?.name ?? "Unknown vendor",
      quantity: Number(r.quantity_ordered),
      unit: r.unit,
      rate: Number(r.unit_price),
      name_match: nameMatch,
    };
  };

  // ── Consumption (goods only, catalogue-linked lines only) ───────────────
  const consumptionByItem = new Map<string, ConsumptionRow[]>();
  if (isGoods && catalogueIds.length) {
    const { data: usage, error: usageErr } = await supabase
      .from("consumption_log_items")
      .select("item_id, quantity_consumed, unit, consumption_logs!inner(logged_at, status)")
      .in("item_id", catalogueIds)
      .eq("consumption_logs.status", "active")
      .gte("consumption_logs.logged_at", windowStartIso(now));
    if (usageErr) return NextResponse.json({ error: usageErr.message }, { status: 500 });
    for (const u of (usage ?? []) as unknown as {
      item_id: string; quantity_consumed: number; unit: string; consumption_logs: Rel<{ logged_at: string }>;
    }[]) {
      const log = one(u.consumption_logs);
      if (!log) continue;
      consumptionByItem.set(u.item_id, [
        ...(consumptionByItem.get(u.item_id) ?? []),
        { logged_at: log.logged_at, quantity: Number(u.quantity_consumed), unit: u.unit },
      ]);
    }
  }

  const lines: LineHistory[] = items.map((line) => {
    const nameIdx = nameLines.findIndex((n) => n.id === line.id);
    const rows = line.item_id
      ? catalogueRows.filter((r) => r.item_id === line.item_id).map((r) => toPurchase(r, false))
      : nameIdx >= 0
        ? nameRows[nameIdx].map((r) => toPurchase(r, true))
        : [];
    return buildLineHistory({
      line: {
        line_id: line.id,
        item_name: line.item_name,
        unit: line.unit,
        quantity: Number(line.quantity_ordered),
        rate: line.unit_price == null ? null : Number(line.unit_price),
        item_id: line.item_id,
      },
      purchases: rows.filter((p): p is PastPurchase => !!p).slice(0, MAX_PURCHASES_PER_LINE),
      consumption: isGoods && line.item_id ? (consumptionByItem.get(line.item_id) ?? []) : [],
      now,
    });
  });

  return NextResponse.json({ lines, consumption_available: isGoods, dead_statuses: DEAD_BILL_STATUSES });
}

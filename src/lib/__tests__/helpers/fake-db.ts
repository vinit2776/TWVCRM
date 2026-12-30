/**
 * In-memory stand-in for the supabase client, for unit tests: select/eq/neq/in/is/not/
 * gte/update/insert/upsert/delete/maybeSingle. Reads return copies (like the real client),
 * targets get their device embed attached, and inserted rows get an id and column defaults.
 */
export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

/** In-memory stand-in for the supabase client: select/eq/neq/in/is/not/update/insert/upsert/delete/maybeSingle. */
let clock = 0; // each insert gets a later created_at, so ordering by time is deterministic

/** `unique` lists columns per table that must stay unique on update (reported as Postgres code 23505). */
export function fakeDb(tables: Tables, opts: { unique?: Record<string, string[]> } = {}) {
  const from = (table: string) => {
    tables[table] ??= [];
    const filters: ((r: Row) => boolean)[] = [];
    let mode: "select" | "update" | "insert" | "upsert" | "delete" = "select";
    let patch: Row = {};
    let payload: Row | Row[] = {};
    let conflict = "";
    let orderBy: { col: string; asc: boolean } | null = null;
    let max = Infinity;
    const raw = () => tables[table].filter((r) => filters.every((f) => f(r)));
    // What a read returns: copies (like the real client), with the device embed attached to targets and access rows.
    const read = () => {
      let rows = raw();
      if (orderBy) {
        const { col, asc } = orderBy;
        rows = [...rows].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1));
      }
      return rows.slice(0, max).map((r) => {
        const c = { ...r };
        if ((table === "staff_enrollment_targets" || table === "cosec_access_users") && !c.device) c.device = (tables.cosec_devices ?? []).find((d) => d.id === c.device_id) ?? null;
        return c;
      });
    };
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.update = (p: Row) => { mode = "update"; patch = p; return b; };
    b.insert = (p: Row | Row[]) => { mode = "insert"; payload = p; return b; };
    b.upsert = (p: Row, o?: { onConflict?: string }) => { mode = "upsert"; payload = p; conflict = o?.onConflict ?? ""; return b; };
    b.delete = () => { mode = "delete"; return b; };
    b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
    b.neq = (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return b; };
    b.in = (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; };
    b.is = (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; };
    b.not = (c: string, op: string, v: unknown) => { filters.push((r) => (op === "is" ? (r[c] ?? null) !== v : r[c] !== v)); return b; };
    b.like = (c: string, v: string) => { const start = v.replace(/%$/, ""); filters.push((r) => String(r[c] ?? "").startsWith(start)); return b; }; // prefix% only
    b.gte = (c: string, v: unknown) => { filters.push((r) => (r[c] as string) >= (v as string)); return b; };
    b.order = (col: string, o?: { ascending?: boolean }) => { orderBy = { col, asc: o?.ascending ?? true }; return b; };
    b.limit = (n: number) => { max = n; return b; };
    // eslint-disable-next-line prefer-const
    let run: () => { data: unknown; error: unknown };
    // insert(...).select().single() returns the row that was inserted.
    b.maybeSingle = async () => {
      if (mode === "insert") { run(); return { data: { ...tables[table][tables[table].length - 1] }, error: null }; }
      return { data: read()[0] ?? null, error: null };
    };
    b.single = b.maybeSingle;
    run = () => {
      if (mode === "update") {
        const targets = raw();
        for (const col of opts.unique?.[table] ?? []) {
          const v = patch[col];
          if (v != null && tables[table].some((r) => r[col] === v && !targets.includes(r))) {
            return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint on ${col}` } };
          }
        }
        for (const r of targets) Object.assign(r, patch);
        return { data: null, error: null };
      }
      if (mode === "insert") { for (const p of Array.isArray(payload) ? payload : [payload]) tables[table].push({ id: `gen-${tables[table].length + 1}`, created_at: new Date(Date.UTC(2026, 0, 1) + clock++ * 1000).toISOString(), ...(table === "staff_enrollment_targets" ? { attempts: 0, last_error: null } : {}), ...p }); return { data: null, error: null }; }
      if (mode === "upsert") {
        const keys = conflict.split(",");
        const p = payload as Row;
        const hit = tables[table].find((r) => keys.every((k) => r[k] === p[k]));
        if (hit) Object.assign(hit, p); else tables[table].push({ ...p });
        return { data: null, error: null };
      }
      if (mode === "delete") { tables[table] = tables[table].filter((r) => !filters.every((f) => f(r))); return { data: null, error: null }; }
      return { data: read(), error: null };
    };
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res);
    return b;
  };
  return { from } as never;
}


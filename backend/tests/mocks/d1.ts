/**
 * In-memory fake D1Database for unit tests. Implements just enough of the
 * D1Database interface (prepare, batch) to back the Database helper.
 */

export interface FakeRow { [key: string]: unknown }

export class FakeD1Database {
  private tables = new Map<string, FakeRow[]>();

  /** Seed a table with rows. Domain-shaped (camelCase) rows are converted to
   * the snake_case column names that real D1 returns. */
  seed(table: string, rows: FakeRow[]): void {
    this.tables.set(table, rows.map((row) => {
      const out: FakeRow = {};
      for (const [key, value] of Object.entries(row)) {
        out[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = value;
      }
      return out;
    }));
  }

  private allRows(table: string): FakeRow[] {
    return this.tables.get(table) ?? [];
  }

  prepare(sql: string): FakePreparedStatement {
    return new FakePreparedStatement(this, sql);
  }

  async batch(statements: FakePreparedStatement[]): Promise<FakeResult[]> {
    const results: FakeResult[] = [];
    for (const stmt of statements) {
      results.push(await stmt.run());
    }
    return results;
  }

  // ---- internals used by FakePreparedStatement ----

  exec(sql: string, params: unknown[]): FakeResult {
    const s = sql.trim();
    const upper = s.toUpperCase();

    if (upper.startsWith('SELECT')) {
      return this.querySelect(s, params);
    }
    if (upper.startsWith('INSERT')) {
      return this.doInsert(s, params);
    }
    if (upper.startsWith('UPDATE')) {
      return this.doUpdate(s, params);
    }
    if (upper.startsWith('DELETE')) {
      return this.doDelete(s, params);
    }
    return { success: true, changes: 0, meta: {}, results: [] };
  }

  private querySelect(sql: string, params: unknown[]): FakeResult {
    // Very small subset: SELECT * FROM table [WHERE col = ?1 AND ...] [ORDER BY ...] [LIMIT ?n] [OFFSET ?n]
    const m = sql.match(/FROM\s+(\w+)/i);
    const table = m ? m[1] : '';
    let rows = this.allRows(table);

    // WHERE clause: col = ?n
    const whereM = sql.match(/WHERE\s+(.+?)(?:ORDER BY|LIMIT|$)/i);
    if (whereM) {
      const where = whereM[1];
      const conditions = where.split(/\s+AND\s+/i);
      for (const cond of conditions) {
        const cm = cond.match(/(\w+)\s*=\s*\?(\d+)/i);
        if (!cm) continue;
        const col = cm[1];
        const idx = parseInt(cm[2], 10) - 1;
        const val = params[idx];
        rows = rows.filter((r) => r[col] === val);
      }
    }

    // ORDER BY col DESC/ASC
    const ob = sql.match(/ORDER BY\s+(\w+)\s+(DESC|ASC)/i);
    if (ob) {
      const col = ob[1];
      const desc = ob[2].toUpperCase() === 'DESC';
      rows = [...rows].sort((a, b) => {
        const av = a[col] as unknown as string;
        const bv = b[col] as unknown as string;
        if (av === bv) return 0;
        return desc ? (av < bv ? 1 : -1) : (av < bv ? -1 : 1);
      });
    }

    // LIMIT ?n OFFSET ?n
    const lm = sql.match(/LIMIT\s+\?(\d+)/i);
    const limit = lm ? parseInt(lm[1], 10) : rows.length;
    const om = sql.match(/OFFSET\s+\?(\d+)/i);
    let offset = om ? parseInt(om[1], 10) : 0;
    if (offset > rows.length) offset = rows.length;
    rows = rows.slice(offset, offset + limit);

    return { success: true, changes: rows.length, meta: {}, results: rows };
  }

  private doInsert(sql: string, params: unknown[]): FakeResult {
    const m = sql.match(/INTO\s+(\w+)/i);
    const table = m ? m[1] : '';
    const rows = this.allRows(table);
    const row: FakeRow = {};
    // Extract columns from INSERT INTO t (col1, col2) VALUES (?1, ?2)
    const colsM = sql.match(/\(([^)]+)\)\s*VALUES/i);
    if (colsM) {
      const cols = colsM[1].split(/\s*,\s*/).map((c) => c.trim());
      cols.forEach((col, i) => { row[col] = params[i]; });
    } else {
      // VALUES only — assume all columns in order; not used by our code.
      Object.assign(row, {});
    }
    if (!row.id) row.id = crypto.randomUUID();
    if (!row.created_at) row.created_at = new Date().toISOString();
    if (!row.updated_at) row.updated_at = new Date().toISOString();
    rows.push(row);
    return { success: true, changes: 1, meta: { changes: 1, last_row_id: row.id as string }, results: [row] };
  }

  private doUpdate(sql: string, params: unknown[]): FakeResult {
    const m = sql.match(/UPDATE\s+(\w+)\s+SET/i);
    const table = m ? m[1] : '';
    const rows = this.allRows(table);
    const setsM = sql.match(/SET\s+([\s\S]+?)\s+WHERE/i);
    const whereM = sql.match(/WHERE\s+(\w+)\s*=\s*\?(\d+)/i);
    let changes = 0;
    if (setsM && whereM) {
      const sets = setsM[1].split(',').map((s) => s.trim()).map((s) => {
        const eq = s.match(/(\w+)\s*=\s*(\?(\d+)|'([^']*)'|(-?\d+(?:\.\d+)?)|NULL\b)/i);
        if (!eq) return null;
        if (eq[2] && eq[2].startsWith('?')) {
          return { col: eq[1], idx: parseInt(eq[3], 10) - 1 };
        }
        if (eq[5] !== undefined) return { col: eq[1], val: Number(eq[5]) };
        if (/^NULL$/i.test(eq[2])) return { col: eq[1], val: null };
        return { col: eq[1], val: eq[4] };
      }).filter(Boolean);
      const wCol = whereM[1];
      const wIdx = parseInt(whereM[2], 10) - 1;
      const wVal = params[wIdx];

      // Handle status IN ('pending', 'failed') condition in WHERE clause
      const statusInMatch = sql.match(/status\s+IN\s*\(([^)]+)\)/i);
      const allowedStatuses = statusInMatch
        ? statusInMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''))
        : null;
      // The lock query's stale-processing branch is an OR, not a status list.
      if (allowedStatuses && /status\s*=\s*'processing'/i.test(sql)) {
        allowedStatuses.push('processing');
      }

      for (const row of rows) {
        if (row[wCol] !== wVal) continue;
        if (allowedStatuses && !allowedStatuses.includes(String(row.status))) continue;
        for (const set of sets as { col: string; idx?: number; val?: unknown }[]) {
          if (set.idx !== undefined) {
            row[set.col] = params[set.idx];
          } else if (set.val !== undefined) {
            row[set.col] = set.val;
          }
        }
        row.updated_at = new Date().toISOString();
        changes++;
      }
    }
    return { success: true, changes, meta: { changes }, results: [] };
  }

  private doDelete(sql: string, params: unknown[]): FakeResult {
    const m = sql.match(/FROM\s+(\w+)\s+WHERE/i);
    const table = m ? m[1] : '';
    const rows = this.allRows(table);
    const whereM = sql.match(/WHERE\s+(\w+)\s*=\s*\?(\d+)/i);
    let changes = 0;
    if (whereM) {
      const col = whereM[1];
      const idx = parseInt(whereM[2], 10) - 1;
      const val = params[idx];
      const filtered = rows.filter((r) => {
        if (r[col] === val) { changes++; return false; }
        return true;
      });
      this.tables.set(table, filtered);
    }
    return { success: true, changes, meta: {}, results: [] };
  }
}

export class FakePreparedStatement {
  constructor(private db: FakeD1Database, private sql: string) {}
  private params: unknown[] = [];
  bind(...params: unknown[]): FakePreparedStatement {
    this.params.push(...params);
    return this;
  }
  async run(): Promise<FakeResult> {
    return this.db.exec(this.sql, this.params);
  }
  async first(): Promise<FakeRow | null> {
    const res = await this.run();
    return (res.results as FakeRow[])?.[0] ?? null;
  }
  async all(): Promise<FakeResult> {
    return this.run();
  }
}

export interface FakeResult {
  success: boolean;
  changes: number;
  meta: { changes?: number; last_row_id?: string };
  results: FakeRow[];
}

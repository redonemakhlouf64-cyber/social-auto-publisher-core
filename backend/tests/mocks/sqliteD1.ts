/**
 * Small D1-shaped adapter over Node's built-in SQLite (Node 22+).
 *
 * This is used only by tests that need real SQLite comparison semantics
 * (notably lock expiry). It intentionally implements the subset of D1 used by
 * Database: prepare -> bind -> run, plus batch.
 */
type SqlValue = string | number | bigint | null | Uint8Array;

// Vite/Vitest cannot resolve node:sqlite as a static import here, so use the
// Node 22 built-in loader at runtime. The tests only run under Node 22+.
const nodeProcess = (globalThis as unknown as { process: { getBuiltinModule(name: string): any } }).process;
const { DatabaseSync } = nodeProcess.getBuiltinModule('node:sqlite');

export class SqliteD1Database {
  private readonly sqlite: any;

  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
  }

  exec(sql: string): void {
    this.sqlite.exec(sql);
  }

  prepare(sql: string): SqlitePreparedStatement {
    return new SqlitePreparedStatement(this.sqlite, sql, []);
  }

  async batch(statements: SqlitePreparedStatement[]): Promise<unknown[]> {
    const results: unknown[] = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }
}

class SqlitePreparedStatement {
  constructor(
    private readonly sqlite: any,
    private readonly sql: string,
    private readonly params: SqlValue[],
  ) {}

  bind(...params: SqlValue[]): SqlitePreparedStatement {
    return new SqlitePreparedStatement(this.sqlite, this.sql, params);
  }

  async run(): Promise<{ success: boolean; results: unknown[]; meta: { changes: number } }> {
    const statement = this.sqlite.prepare(this.sql);
    if (/^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql)) {
      return {
        success: true,
        results: statement.all(...this.params),
        meta: { changes: 0 },
      };
    }
    const result = statement.run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: Number(result.changes ?? 0) },
    };
  }

  async all(): Promise<{ success: boolean; results: unknown[]; meta: { changes: number } }> {
    return this.run();
  }

  async first(): Promise<unknown | null> {
    const result = await this.run();
    return (result.results as unknown[])[0] ?? null;
  }
}

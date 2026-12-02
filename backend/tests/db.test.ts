import { describe, it, expect, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { Database } from '../src/db';

function fakeD1() {
  const run = vi.fn().mockResolvedValue({ results: [], success: true });
  const bind = vi.fn().mockReturnValue({ run });
  const prepare = vi.fn().mockReturnValue({ bind, run });
  return { prepare, bind, run };
}

describe('Database.query', () => {
  it('binds all parameters in a single bind call', async () => {
    const fake = fakeD1();
    const db = new Database(fake as unknown as D1Database);

    await db.query('SELECT ?1, ?2', ['a', 'b']);

    expect(fake.prepare).toHaveBeenCalledWith('SELECT ?1, ?2');
    expect(fake.bind).toHaveBeenCalledTimes(1);
    expect(fake.bind).toHaveBeenCalledWith('a', 'b');
    expect(fake.run).toHaveBeenCalledTimes(1);
  });

  it('skips bind when there are no parameters', async () => {
    const fake = fakeD1();
    const db = new Database(fake as unknown as D1Database);

    await db.query('SELECT 1');

    expect(fake.bind).not.toHaveBeenCalled();
    expect(fake.run).toHaveBeenCalledTimes(1);
  });
});

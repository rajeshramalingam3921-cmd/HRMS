import { describe, expect, it } from 'vitest';
import * as shared from '../src/index.js';

/**
 * Update (PATCH) schemas must never fill in defaults: in Zod 4 `.partial()` keeps `.default()`,
 * which silently overwrote stored values (e.g. archiving a course cleared "mandatory").
 */
describe('update schemas', () => {
  const updates = Object.entries(shared).filter(([k, v]) => /Update(Schema)?$|UpdateSchema$/.test(k) && v && typeof (v as { safeParse?: unknown }).safeParse === 'function');
  it('found the update schemas', () => expect(updates.length).toBeGreaterThan(10));
  for (const [name, schema] of updates) {
    it(`${name} adds nothing to an empty update`, () => {
      const r = (schema as { safeParse: (v: unknown) => { success: boolean; data?: unknown } }).safeParse({});
      if (r.success) expect(r.data).toEqual({});
    });
  }
});

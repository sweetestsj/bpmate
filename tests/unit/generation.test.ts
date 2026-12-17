import { describe, expect, it } from 'vitest';
import { createGenerationGuard } from '../../src/core';

describe('createGenerationGuard', () => {
  it('increments monotonically and checks current generation strictly', () => {
    const guard = createGenerationGuard();
    expect(guard.current()).toBe(0);
    expect(guard.isCurrent(0)).toBe(true);

    const g1 = guard.next();
    expect(g1).toBe(1);
    expect(guard.current()).toBe(1);
    expect(guard.isCurrent(1)).toBe(true);
    expect(guard.isCurrent(0)).toBe(false);

    const g2 = guard.next();
    expect(g2).toBe(2);
    expect(guard.isCurrent(1)).toBe(false);
    expect(guard.isCurrent(2)).toBe(true);
  });

  it('invalidates active flows including cache-hit fast paths', async () => {
    const guard = createGenerationGuard();
    const committed: string[] = [];

    async function loadPack(packName: string, cacheHit: boolean) {
      const gen = guard.next();
      const data = cacheHit ? `cached:${packName}` : await Promise.resolve(`net:${packName}`);
      if (cacheHit) {
        await Promise.resolve();
      }
      if (!guard.isCurrent(gen)) {
        return false;
      }
      committed.push(data);
      return true;
    }

    const p1 = loadPack('mimics', true);
    const p2 = loadPack('papillary', false);
    const [ok1, ok2] = await Promise.all([p1, p2]);

    expect(ok1).toBe(false);
    expect(ok2).toBe(true);
    expect(committed).toEqual(['net:papillary']);

    const invalidatedToken = guard.invalidate();
    expect(invalidatedToken).toBe(3);
    expect(guard.isCurrent(2)).toBe(false);
    expect(guard.isCurrent(3)).toBe(true);
  });

  it('rejects non-integer, negative, and non-finite generation probes', () => {
    const guard = createGenerationGuard();
    guard.next();
    expect(guard.isCurrent(-1)).toBe(false);
    expect(guard.isCurrent(1.5)).toBe(false);
    expect(guard.isCurrent(Number.NaN)).toBe(false);
    expect(guard.isCurrent(Number.POSITIVE_INFINITY)).toBe(false);

    const sanitized = createGenerationGuard(-10);
    expect(sanitized.current()).toBe(0);
  });
});

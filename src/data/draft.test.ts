import { describe, expect, it } from 'vitest';
import { DRAFT_KEY, clearDraft, getDraft, setDraft } from './draft';
import type { StorageLike } from './repository';

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

class BrokenStorage implements StorageLike {
  getItem(): string | null {
    throw new Error('blocked');
  }
  setItem(): void {
    throw new Error('quota');
  }
  removeItem(): void {
    throw new Error('blocked');
  }
}

const now = new Date('2026-11-30T12:00:00Z');

describe('draft storage', () => {
  it('returns null when nothing is saved', () => {
    expect(getDraft(new MemoryStorage())).toBeNull();
  });

  it('round-trips lines and the base kit id', () => {
    const storage = new MemoryStorage();
    setDraft(storage, { lines: [{ productId: 'a', quantity: 2 }], baseKitId: 'mini-1' }, now);
    expect(getDraft(storage)).toEqual({
      lines: [{ productId: 'a', quantity: 2 }],
      baseKitId: 'mini-1',
      updatedAt: now.toISOString(),
    });
  });

  it('omits the base kit id when there is none', () => {
    const storage = new MemoryStorage();
    setDraft(storage, { lines: [{ productId: 'a', quantity: 1 }] }, now);
    expect(getDraft(storage)?.baseKitId).toBeUndefined();
  });

  it('removes the entry when saving an empty draft without a base', () => {
    const storage = new MemoryStorage();
    setDraft(storage, { lines: [{ productId: 'a', quantity: 1 }] }, now);
    setDraft(storage, { lines: [] }, now);
    expect(storage.data.has(DRAFT_KEY)).toBe(false);
  });

  it('keeps an empty draft that still has a base kit', () => {
    const storage = new MemoryStorage();
    setDraft(storage, { lines: [], baseKitId: 'mini-1' }, now);
    expect(getDraft(storage)).toMatchObject({ lines: [], baseKitId: 'mini-1' });
  });

  it('clears the draft', () => {
    const storage = new MemoryStorage();
    setDraft(storage, { lines: [{ productId: 'a', quantity: 1 }] }, now);
    clearDraft(storage);
    expect(getDraft(storage)).toBeNull();
  });

  it('treats corrupt JSON as no draft and removes it', () => {
    const storage = new MemoryStorage();
    storage.setItem(DRAFT_KEY, '{not json');
    expect(getDraft(storage)).toBeNull();
    expect(storage.data.has(DRAFT_KEY)).toBe(false);
  });

  it('treats a wrong shape as no draft', () => {
    const storage = new MemoryStorage();
    storage.setItem(DRAFT_KEY, JSON.stringify({ lines: 'nope' }));
    expect(getDraft(storage)).toBeNull();
    storage.setItem(DRAFT_KEY, JSON.stringify([1, 2]));
    expect(getDraft(storage)).toBeNull();
  });

  it('drops invalid lines but keeps valid ones', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        lines: [
          { productId: 'a', quantity: 2 },
          { productId: '', quantity: 1 },
          { productId: 'b', quantity: -1 },
          { productId: 'c', quantity: 1.5 },
          { productId: 'd' },
          null,
        ],
        updatedAt: now.toISOString(),
      }),
    );
    expect(getDraft(storage)?.lines).toEqual([{ productId: 'a', quantity: 2 }]);
  });

  it('is a safe no-op without storage or with blocked storage', () => {
    expect(getDraft(null)).toBeNull();
    expect(() => setDraft(null, { lines: [{ productId: 'a', quantity: 1 }] })).not.toThrow();
    expect(() => clearDraft(null)).not.toThrow();
    const broken = new BrokenStorage();
    expect(getDraft(broken)).toBeNull();
    expect(() => setDraft(broken, { lines: [{ productId: 'a', quantity: 1 }] })).not.toThrow();
    expect(() => clearDraft(broken)).not.toThrow();
  });

  it('keeps the chosen variant of a line', () => {
    const storage = new MemoryStorage();
    setDraft(storage, { lines: [{ productId: 'p1', quantity: 2, variantId: 'v1' }, { productId: 'p2', quantity: 1 }] }, now);
    expect(getDraft(storage)?.lines).toEqual([{ productId: 'p1', quantity: 2, variantId: 'v1' }, { productId: 'p2', quantity: 1 }]);
  });
});

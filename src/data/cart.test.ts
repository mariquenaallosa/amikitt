import { describe, expect, it } from 'vitest';
import { addKitBox, clearCart, getCartBoxes, removeKitBox, setKitBoxDedication, CART_KEY } from './cart';
import type { StorageLike } from './repository';

function memoryStorage(initial: Record<string, string> = {}): StorageLike {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

describe('kit cart', () => {
  it('keeps repeated and mixed boxes as separate entries with their own dedications', () => {
    const storage = memoryStorage();
    addKitBox(storage, 'mini-1');
    addKitBox(storage, 'mini-1');
    addKitBox(storage, 'premium-ella');
    setKitBoxDedication(storage, 0, 'Para vos');
    setKitBoxDedication(storage, 1, 'Gracias');

    expect(getCartBoxes(storage)).toEqual([
      { kitId: 'mini-1', dedication: 'Para vos' },
      { kitId: 'mini-1', dedication: 'Gracias' },
      { kitId: 'premium-ella' },
    ]);

    removeKitBox(storage, 1);
    expect(getCartBoxes(storage)).toEqual([
      { kitId: 'mini-1', dedication: 'Para vos' },
      { kitId: 'premium-ella' },
    ]);

    clearCart(storage);
    expect(getCartBoxes(storage)).toEqual([]);
  });

  it('treats corrupt storage as an empty cart', () => {
    const storage = memoryStorage({ [CART_KEY]: '{broken' });
    expect(getCartBoxes(storage)).toEqual([]);
    expect(storage.getItem(CART_KEY)).toBeNull();
  });
});

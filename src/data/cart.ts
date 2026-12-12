import type { StorageLike } from './repository';

/**
 * Predefined kits chosen for one multi-box order. Each entry is one physical
 * box, so repeated kits stay separate and can carry different dedications.
 */
export const CART_KEY = 'amikit:v1:cart';

export interface CartBox {
  kitId: string;
  dedication?: string;
}

interface StoredCart {
  boxes: CartBox[];
}

function isCartBox(value: unknown): value is CartBox {
  if (typeof value !== 'object' || value === null) return false;
  const box = value as Record<string, unknown>;
  return typeof box.kitId === 'string' && box.kitId.length > 0 && (box.dedication === undefined || typeof box.dedication === 'string');
}

function normalizeBox(box: CartBox): CartBox {
  const dedication = box.dedication?.replace(/\r\n?/g, '\n').trim();
  return dedication ? { kitId: box.kitId, dedication } : { kitId: box.kitId };
}

function notifyCartChanged(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('amikit:cart-changed'));
  } catch {
    // Storage events are a progressive enhancement for the header cart count.
  }
}

function saveCartBoxes(storage: StorageLike | null, boxes: CartBox[]): CartBox[] {
  if (!storage) return boxes;
  try {
    if (boxes.length === 0) storage.removeItem(CART_KEY);
    else storage.setItem(CART_KEY, JSON.stringify({ boxes } satisfies StoredCart));
  } catch {
    // Blocked storage: the cart still works for this visit through returned state.
  }
  notifyCartChanged();
  return boxes;
}

/** Reads the cart. Missing, blocked or corrupt data all mean "empty cart". */
export function getCartBoxes(storage: StorageLike | null): CartBox[] {
  if (!storage) return [];
  let raw: string | null;
  try {
    raw = storage.getItem(CART_KEY);
  } catch {
    return [];
  }
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as StoredCart).boxes)) {
      return ((parsed as StoredCart).boxes as unknown[]).filter(isCartBox).map(normalizeBox);
    }
  } catch {
    // Corrupt JSON: fall through and discard it.
  }
  clearCart(storage);
  return [];
}

export function addKitBox(storage: StorageLike | null, kitId: string): CartBox[] {
  if (!kitId) return getCartBoxes(storage);
  const boxes = [...getCartBoxes(storage), { kitId }];
  return saveCartBoxes(storage, boxes);
}

export function setKitBoxDedication(storage: StorageLike | null, index: number, dedication: string): CartBox[] {
  const boxes = getCartBoxes(storage);
  if (index < 0 || index >= boxes.length) return boxes;
  boxes[index] = normalizeBox({ kitId: boxes[index].kitId, dedication });
  return saveCartBoxes(storage, boxes);
}

export function removeKitBox(storage: StorageLike | null, index: number): CartBox[] {
  const boxes = getCartBoxes(storage).filter((_, position) => position !== index);
  return saveCartBoxes(storage, boxes);
}

export function clearCart(storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.removeItem(CART_KEY);
  } catch {
    // Nothing to clean up if storage is blocked.
  }
  notifyCartChanged();
}

import type { CustomKitLine } from '../domain/pricing';
import type { StorageLike } from './repository';

/**
 * The in-progress custom kit, kept on the device so a returning customer picks
 * up where they left off. Shared by the builder and the order page.
 */
export const DRAFT_KEY = 'amikit:v1:draft';

export interface KitDraft {
  lines: CustomKitLine[];
  /** Set while the kit started from a pre-designed kit ("use as base"). */
  baseKitId?: string;
  updatedAt: string;
}

export type KitDraftInput = Pick<KitDraft, 'lines' | 'baseKitId'>;

function isLine(value: unknown): value is CustomKitLine {
  if (typeof value !== 'object' || value === null) return false;
  const { productId, quantity } = value as Record<string, unknown>;
  return (
    typeof productId === 'string' &&
    productId.length > 0 &&
    typeof quantity === 'number' &&
    Number.isInteger(quantity) &&
    quantity > 0
  );
}

/** Reads the draft. Missing, blocked or corrupt data all mean "no draft". */
export function getDraft(storage: StorageLike | null): KitDraft | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(DRAFT_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as KitDraft).lines)) {
      const data = parsed as Record<string, unknown>;
      const draft: KitDraft = {
        lines: (data.lines as unknown[]).filter(isLine).map((l) => ({ productId: l.productId, quantity: l.quantity, ...(typeof l.variantId === 'string' && l.variantId ? { variantId: l.variantId } : {}) })),
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
      };
      if (typeof data.baseKitId === 'string' && data.baseKitId) draft.baseKitId = data.baseKitId;
      return draft;
    }
  } catch {
    // Corrupt JSON: fall through and discard it.
  }
  clearDraft(storage);
  return null;
}

function notifyDraftChanged(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('amikit:draft-changed'));
  } catch {
    // Synchronization is a progressive enhancement for cart surfaces.
  }
}

/** Saves the draft. An empty draft with no base is removed instead. */
export function setDraft(storage: StorageLike | null, draft: KitDraftInput, now: Date = new Date()): void {
  if (!storage) return;
  if (draft.lines.length === 0 && !draft.baseKitId) {
    clearDraft(storage);
    return;
  }
  const value: KitDraft = { lines: draft.lines, updatedAt: now.toISOString() };
  if (draft.baseKitId) value.baseKitId = draft.baseKitId;
  try {
    storage.setItem(DRAFT_KEY, JSON.stringify(value));
  } catch {
    // Quota or blocked storage: the kit still works for this visit.
  }
  notifyDraftChanged();
}

export function clearDraft(storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing to clean up if storage is blocked.
  }
  notifyDraftChanged();
}

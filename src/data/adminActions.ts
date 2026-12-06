import { adjustStock, buildKit, buildProduct, describeAdjustError, validateKitForm, validateProductForm } from '../domain';
import type { AdjustMeta, CatalogErrors, KitFormValues, Order, ProductFormValues, StockAdjustment, VariantAssignment } from '../domain';
import { ApiError, apiSend } from './api';
import type { Repository } from './repository';

/*
 * Admin use cases. Order actions are thin API clients (the server owns the transitions and stock
 * movements). Catalog and stock actions still read through the repository; stock moves in a later task.
 */

export type ActionResult =
  | { ok: true; id?: string }
  | { ok: false; error: string; message: string; errors?: CatalogErrors };

const ok = (id?: string): ActionResult => ({ ok: true, id });

const ORDER_ERRORS: Record<string, string> = {
  not_found: 'No encontramos ese pedido. Actualizá la lista.',
  invalid_transition: 'Ese pedido ya cambió de estado. Actualizá la lista para ver el estado actual.',
  invalid_status: 'Este pedido ya está cerrado: no se pueden cambiar sus variantes.',
  assignment_incomplete: 'Faltan variantes por asignar en este pedido.',
  stock_conflict: 'El stock cambió mientras tanto. Actualizá y probá de nuevo.',
  insufficient_stock: 'No hay stock suficiente de esas variantes.',
  quantity_mismatch: 'Las cantidades repartidas tienen que sumar lo que pidió el cliente.',
  unknown_variant: 'Una de las variantes no existe o no es de ese producto.',
  invalid_assignments: 'Revisá las cantidades: tienen que ser enteros desde 1.',
  unauthorized: 'Tu sesión venció. Volvé a ingresar.',
};

async function callOrderApi(path: string, payload: unknown, id: string): Promise<ActionResult> {
  try {
    await apiSend(path, 'POST', payload);
    return ok(id);
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.code, message: ORDER_ERRORS[error.code] ?? 'No pudimos completar la acción. Probá de nuevo.' };
    }
    return { ok: false, error: 'network', message: 'No hay conexión con el servidor. Revisá internet y probá de nuevo.' };
  }
}

/** Thin client for `POST /api/admin/orders/:id/status`; the server owns the rules and the stock movements. */
export function setOrderStatusAction(orderId: string, status: 'Confirmed' | 'Assembled' | 'Delivered' | 'Cancelled'): Promise<ActionResult> {
  return callOrderApi(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, { status }, orderId);
}

export const confirmOrderAction = (orderId: string): Promise<ActionResult> => setOrderStatusAction(orderId, 'Confirmed');

/** Confirmed -> Assembled -> Delivered. */
export function advanceOrderAction(order: Pick<Order, 'id' | 'status'>): Promise<ActionResult> {
  if (order.status === 'Confirmed') return setOrderStatusAction(order.id, 'Assembled');
  if (order.status === 'Assembled') return setOrderStatusAction(order.id, 'Delivered');
  return Promise.resolve({ ok: false, error: 'invalid_transition', message: ORDER_ERRORS.invalid_transition });
}

export const cancelOrderAction = (orderId: string): Promise<ActionResult> => setOrderStatusAction(orderId, 'Cancelled');

/** `POST /api/admin/orders/:id/assignments`. The same idempotency key is safe to retry. */
export function reassignOrderAction(orderId: string, assignments: VariantAssignment[], idempotencyKey: string): Promise<ActionResult> {
  return callOrderApi(
    `/api/admin/orders/${encodeURIComponent(orderId)}/assignments`,
    { idempotencyKey, assignments: assignments.map((a) => ({ variantId: a.variantId, quantity: a.quantity })) },
    orderId,
  );
}

export async function adjustStockAction(
  repo: Repository,
  variantId: string,
  adjustment: StockAdjustment,
  meta: Omit<AdjustMeta, 'id'> & { id?: string },
): Promise<ActionResult> {
  const products = await repo.listProducts();
  const id = meta.id ?? `adjust:${variantId}:${meta.now}:${Math.random().toString(36).slice(2, 8)}`;
  const result = adjustStock(products, variantId, adjustment, { ...meta, id });
  if (!result.ok) return { ok: false, error: result.error, message: describeAdjustError(result.error) };
  await repo.saveProducts(result.products);
  await repo.saveStockMovements([result.movement]);
  return ok(variantId);
}

const INVALID_FORM = 'Revisá los campos marcados.';

export async function saveProductAction(
  repo: Repository,
  values: ProductFormValues,
  existingId: string | undefined,
  now: string,
): Promise<ActionResult> {
  const validation = validateProductForm(values);
  if (!validation.ok) return { ok: false, error: 'invalid', message: INVALID_FORM, errors: validation.errors };

  const products = await repo.listProducts();
  const existing = existingId ? products.find((p) => p.id === existingId) : undefined;
  if (existingId && !existing) {
    return { ok: false, error: 'not_found', message: 'Ese producto ya no existe. Actualizá la lista.' };
  }
  const taken = new Set(products.flatMap((p) => [p.id, ...p.variants.map((v) => v.id)]));
  const { product, loaded } = buildProduct(values, existing, taken);
  await repo.saveProduct(product);
  if (loaded.length > 0) {
    await repo.saveStockMovements(
      loaded.map((l) => ({
        id: `load:${l.variantId}:${now}`,
        variantId: l.variantId,
        reason: 'load' as const,
        stockDelta: l.quantity,
        reservedDelta: 0,
        timestamp: now,
        note: 'Stock inicial',
      })),
    );
  }
  return ok(product.id);
}

export async function saveKitAction(repo: Repository, values: KitFormValues, existingId: string | undefined): Promise<ActionResult> {
  const [products, kits] = await Promise.all([repo.listProducts(), repo.listKits()]);
  const validation = validateKitForm(values, products);
  if (!validation.ok) return { ok: false, error: 'invalid', message: INVALID_FORM, errors: validation.errors };

  const existing = existingId ? kits.find((k) => k.id === existingId) : undefined;
  if (existingId && !existing) {
    return { ok: false, error: 'not_found', message: 'Ese kit ya no existe. Actualizá la lista.' };
  }
  const { kit, items } = buildKit(values, existing, new Set(kits.map((k) => k.id)));
  await repo.saveKit(kit);
  await repo.saveKitItems(kit.id, items);
  return ok(kit.id);
}

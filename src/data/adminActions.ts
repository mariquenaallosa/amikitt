import { buildKit, buildProduct, validateKitForm, validateProductForm } from '../domain';
import type { CatalogErrors, KitFormValues, Order, ProductFormValues, StockAdjustment, VariantAssignment } from '../domain';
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

const STOCK_ERRORS: Record<string, string> = {
  below_reserved: 'No se puede dejar el stock físico por debajo de lo reservado para pedidos.',
  unknown_variant: 'Esa variante ya no existe. Actualizá la lista.',
  invalid_request: 'Revisá el número y el motivo: tiene que ser un entero y el motivo no puede estar vacío.',
  invalid_amount: 'Ingresá un número entero.',
  unauthorized: 'Tu sesión venció. Volvé a ingresar.',
};

/**
 * Thin client for `POST /api/admin/stock`. The server applies the change through a D1 movement.
 * Retrying with the same `operationId` is safe: it can never be applied twice.
 */
export async function adjustStockAction(
  variantId: string,
  adjustment: StockAdjustment,
  meta: { note: string; operationId?: string },
): Promise<ActionResult> {
  const operationId = meta.operationId ?? crypto.randomUUID();
  const payload = {
    operationId,
    variantId,
    mode: adjustment.mode,
    amount: adjustment.mode === 'set' ? adjustment.value : adjustment.amount,
    note: meta.note,
  };
  try {
    await apiSend('/api/admin/stock', 'POST', payload);
    return ok(variantId);
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.code, message: STOCK_ERRORS[error.code] ?? 'No pudimos ajustar el stock. Probá de nuevo.' };
    }
    return { ok: false, error: 'network', message: 'No hay conexión con el servidor. Revisá internet y probá de nuevo.' };
  }
}

const INVALID_FORM = 'Revisá los campos marcados.';

const CATALOG_ERRORS: Record<string, string> = {
  kit_reference: 'Este producto forma parte de un kit activo: desactivá el kit primero o sacalo de su contenido.',
  variant_conflict: 'Hay un conflicto con las variantes. Actualizá la lista y probá de nuevo.',
  invalid_product: 'Revisá los campos marcados.',
  invalid_kit: 'Revisá los campos marcados.',
  not_found: 'Ya no existe. Actualizá la lista.',
  history_exists: 'Tiene historial asociado y no se puede eliminar.',
  unauthorized: 'Tu sesión venció. Volvé a ingresar.',
};

function catalogFailure(error: unknown): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.code, message: CATALOG_ERRORS[error.code] ?? 'No pudimos guardar los cambios. Probá de nuevo.' };
  }
  return { ok: false, error: 'network', message: 'No hay conexión con el servidor. Revisá internet y probá de nuevo.' };
}

/** `PATCH /api/admin/products/:id` — flips visibility only; the server guards kit references. */
export async function setProductActiveAction(id: string, active: boolean): Promise<ActionResult> {
  try {
    await apiSend(`/api/admin/products/${encodeURIComponent(id)}`, 'PATCH', { active });
    return ok(id);
  } catch (error) {
    return catalogFailure(error);
  }
}

/** `PATCH /api/admin/kits/:id` — flips visibility only. */
export async function setKitActiveAction(id: string, active: boolean): Promise<ActionResult> {
  try {
    await apiSend(`/api/admin/kits/${encodeURIComponent(id)}`, 'PATCH', { active });
    return ok(id);
  } catch (error) {
    return catalogFailure(error);
  }
}

export async function saveProductAction(
  repo: Repository,
  values: ProductFormValues,
  existingId: string | undefined,
  _now?: string,
): Promise<ActionResult> {
  const validation = validateProductForm(values);
  if (!validation.ok) return { ok: false, error: 'invalid', message: INVALID_FORM, errors: validation.errors };

  const products = await repo.listProducts();
  const existing = existingId ? products.find((p) => p.id === existingId) : undefined;
  if (existingId && !existing) {
    return { ok: false, error: 'not_found', message: 'Ese producto ya no existe. Actualizá la lista.' };
  }
  const taken = new Set(products.flatMap((p) => [p.id, ...p.variants.map((v) => v.id)]));
  const { product } = buildProduct(values, existing, taken);
  try {
    // The product API records the initial `load` movement itself; posting it here would double the stock.
    await repo.saveProduct(product);
  } catch (error) {
    return catalogFailure(error);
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
  try {
    await repo.saveKit(kit);
    await repo.saveKitItems(kit.id, items);
  } catch (error) {
    return catalogFailure(error);
  }
  return ok(kit.id);
}

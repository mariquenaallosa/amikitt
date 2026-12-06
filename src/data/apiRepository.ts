import type { CustomerInput, KitTemplate, KitTemplateItem, Order, Product, StockMovement } from '../domain';
import { ApiError, apiFetch, apiSend } from './api';
import type { Repository } from './repository';

interface Catalog {
  products: Product[];
  kits: KitTemplate[];
  kitItems: KitTemplateItem[];
}

/** One catalog request per page load, shared by every repository instance. */
const catalogRequests = new Map<string, Promise<Catalog>>();

const catalogKey = (base: string, admin: boolean): string => `${base}${admin ? '/admin' : ''}/catalog`;

export function resetCatalogCache(): void {
  catalogRequests.clear();
}

const IMAGE_PREFIX = '/api/images/';
const imageKeyOf = (photo?: string): string | null => (photo?.startsWith(IMAGE_PREFIX) ? photo.slice(IMAGE_PREFIX.length) : null);

function productPayload(product: Product) {
  return {
    name: product.name,
    description: product.description ?? null,
    price: product.price,
    active: product.active,
    imageKey: imageKeyOf(product.photo),
    variants: product.variants.map((variant) => ({ id: variant.id, label: variant.label, stock: variant.stock, imageKey: imageKeyOf(variant.photo) })),
  };
}

function kitPayload(kit: KitTemplate, items: KitTemplateItem[]) {
  return {
    name: kit.name,
    size: kit.size,
    price: kit.price,
    active: kit.active,
    season: kit.season ?? null,
    description: kit.description ?? null,
    imageKey: imageKeyOf(kit.photo),
    maxUnits: kit.maxUnits ?? null,
    items: items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
  };
}

/** Repository backed by the Cloudflare Pages Functions API. Failures always throw ApiError. */
export class ApiRepository implements Repository {
  /** A kit waiting for its recipe: the admin actions save the kit, then its items. */
  private pendingKit: KitTemplate | null = null;

  /**
   * `admin` reads `/api/admin/catalog` (inactive products and sold-out stock included) instead of the
   * public catalog. Every write drops the cached catalog so the next read is fresh.
   */
  constructor(private readonly base: string, private readonly admin = false) {}

  /** Forget the cached catalog; the next read fetches it again. */
  invalidate(): void {
    catalogRequests.delete(catalogKey(this.base, this.admin));
  }

  private catalog(): Promise<Catalog> {
    const key = catalogKey(this.base, this.admin);
    let request = catalogRequests.get(key);
    if (!request) {
      request = apiFetch<Catalog>(key);
      catalogRequests.set(key, request);
      request.catch(() => {
        if (catalogRequests.get(key) === request) catalogRequests.delete(key);
      });
    }
    return request;
  }

  async listProducts() {
    return (await this.catalog()).products;
  }
  async getProduct(id: string) {
    return (await this.catalog()).products.find((product) => product.id === id);
  }
  async saveProduct(product: Product) {
    this.invalidate();
    const payload = productPayload(product);
    try {
      await apiSend(`${this.base}/admin/products/${encodeURIComponent(product.id)}`, 'PUT', payload);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      await apiSend(`${this.base}/admin/products`, 'POST', payload);
    }
  }
  async saveProducts(products: Product[]) {
    for (const product of products) await this.saveProduct(product);
  }

  async listKits() {
    return (await this.catalog()).kits;
  }
  async getKit(id: string) {
    return (await this.catalog()).kits.find((kit) => kit.id === id);
  }
  async saveKit(kit: KitTemplate) {
    this.pendingKit = kit;
  }
  async listKitItems(kitId?: string) {
    const items = (await this.catalog()).kitItems;
    return kitId ? items.filter((item) => item.kitId === kitId) : items;
  }
  async saveKitItems(kitId: string, items: KitTemplateItem[]) {
    this.invalidate();
    const kit = this.pendingKit?.id === kitId ? this.pendingKit : undefined;
    this.pendingKit = null;
    if (!kit) throw new ApiError(400, 'kit_required', 'Guardá el kit antes de guardar su receta.');
    const payload = kitPayload(kit, items);
    try {
      await apiSend(`${this.base}/admin/kits/${encodeURIComponent(kitId)}`, 'PUT', payload);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      await apiSend(`${this.base}/admin/kits`, 'POST', payload);
    }
  }

  async listOrders() {
    return (await apiFetch<{ orders: Order[] }>(`${this.base}/admin/orders`)).orders;
  }
  /** There is no per-order admin route: the order comes from the list. */
  async getOrder(id: string) {
    return (await this.listOrders()).find((order) => order.id === id);
  }
  /** Orders change only through `POST /admin/orders/:id/status` and `/assignments`; see adminActions. */
  async saveOrder(_order: Order): Promise<void> {
    throw new ApiError(405, 'not_supported', 'Los pedidos se modifican con sus acciones: confirmar, armar, entregar, cancelar o cambiar variantes.');
  }

  async listStockMovements(variantId?: string) {
    const query = variantId ? `?variantId=${encodeURIComponent(variantId)}` : '';
    return (await apiFetch<{ movements: StockMovement[] }>(`${this.base}/admin/stock-movements${query}`)).movements;
  }
  /** Stock changes go through `POST /admin/stock` (adjustStockAction); movements are never written by the client. */
  async saveStockMovements(_movements: StockMovement[]): Promise<void> {
    throw new ApiError(405, 'not_supported', 'El stock se ajusta con la acción de ajuste; el historial no se escribe desde el navegador.');
  }

  async reset() {
    await apiSend(`${this.base}/admin/reset`, 'POST');
  }
}

export interface CheckoutRequest {
  idempotencyKey: string;
  source: { type: 'kit'; kitId: string } | { type: 'custom' };
  lines: { productId: string; quantity: number; variantId?: string }[];
  customer: CustomerInput;
}

/** `POST /api/orders` (public checkout). The server reserves stock immediately and expires the order after 24 hours. */
export function submitCheckout(base: string, request: CheckoutRequest): Promise<{ order: Order; confirmationToken: string | null; replayed: boolean }> {
  return apiSend(`${base}/orders`, 'POST', request);
}

/** `GET /api/orders/confirmation?token=...`; the only public way to read an order. */
export async function fetchConfirmation(base: string, token: string): Promise<Order> {
  return (await apiFetch<{ order: Order }>(`${base}/orders/confirmation?token=${encodeURIComponent(token)}`)).order;
}

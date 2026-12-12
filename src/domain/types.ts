/** Money is always an integer amount of Argentine pesos (ARS). */
export type Money = number;

export interface Variant {
  id: string;
  productId: string;
  label: string;
  photo?: string;
  /** Physical units on the shelf. */
  stock: number;
  /** Units promised to confirmed orders that have not left yet. */
  reserved: number;
}

export interface Product {
  id: string;
  name: string;
  description?: string;
  /** Optional, unused today; kept ready for future categories. */
  category?: string;
  price: Money;
  active: boolean;
  /** True while the item is not confirmed by the client; the UI labels it "Ejemplo". */
  example?: boolean;
  photo?: string;
  variants: Variant[];
}

export interface KitTemplate {
  id: string;
  name: string;
  /** Box size, for example "Mini", "Medio", "Premium". */
  size: string;
  price: Money;
  active: boolean;
  season?: string;
  description?: string;
  photo?: string;
  /** Optional limit, empty for now so it can be switched on later. */
  maxUnits?: number;
}

export interface KitTemplateItem {
  kitId: string;
  productId: string;
  quantity: number;
}

export type OrderStatus =
  | 'Pending'
  | 'Confirmed'
  | 'Assembled'
  | 'Delivered'
  | 'Cancelled'
  | 'Expired';

export type Fulfillment = 'pickup' | 'delivery';
export type PaymentMethod = 'transfer' | 'cash';

/** A concrete variant chosen by the customer, system, or team to fill part of an order item. */
export interface VariantAssignment {
  variantId: string;
  variantLabel: string;
  quantity: number;
  selectedBy: 'customer' | 'system' | 'admin';
}

export interface OrderItem {
  productId: string;
  productName: string;
  quantity: number;
  /** Price per unit. Zero until confirmation freezes it. */
  unitPrice: Money;
  /** Filled by the team at confirmation. Quantities must add up to `quantity`. */
  assignments?: VariantAssignment[];
}

/** One physical predefined-kit box frozen in a multi-kit order. */
export interface OrderKitBox {
  kitTemplateId: string;
  kitName: string;
  kitPrice: Money;
  dedication?: string;
  sortOrder: number;
}

export interface Order {
  id: string;
  code: string;
  status: OrderStatus;
  /** "kit" is a pre-designed kit at a fixed price; "custom" is sum of products. */
  kind: 'kit' | 'custom';
  kitTemplateId?: string;
  kitName?: string;
  /** Fixed kit price captured when the customer submitted the order. */
  kitPrice?: Money;
  /** Per-box snapshots for multi-kit orders. Legacy single-kit orders use the fields above. */
  kitBoxes?: OrderKitBox[];
  /** Personalized-box subtotal frozen in a mixed order (its dedication uses `dedication`). */
  customTotal?: Money;
  customerName: string;
  fulfillment: Fulfillment;
  address?: string;
  dedication?: string;
  paymentMethod: PaymentMethod;
  items: OrderItem[];
  total: Money;
  createdAt: string;
  expiresAt: string;
  confirmedAt?: string;
  assembledAt?: string;
  deliveredAt?: string;
  cancelledAt?: string;
}

export type StockMovementReason =
  | 'reserve'
  | 'release'
  | 'deliver'
  | 'load'
  | 'adjust';

export interface StockMovement {
  id: string;
  variantId: string;
  orderId?: string;
  reason: StockMovementReason;
  /** Change to physical stock. */
  stockDelta: number;
  /** Change to reserved stock. */
  reservedDelta: number;
  timestamp: string;
  /** Free text the team wrote for manual changes (adjust, load). */
  note?: string;
}

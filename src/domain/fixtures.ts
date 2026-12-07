import type { KitTemplate, KitTemplateItem, Money, Product, Variant } from './types';

export function variant(
  id: string,
  productId: string,
  stock: number,
  reserved = 0,
  _legacyPrice?: Money,
): Variant {
  return { id, productId, label: id, stock, reserved };
}

export function product(id: string, variants: Variant[], name = id, price = 5000): Product {
  return { id, name, price, active: true, variants };
}

export const kit: KitTemplate = {
  id: 'kit-test',
  name: 'Test kit',
  size: 'Mini',
  price: 15000,
  active: true,
};

export const recipe: KitTemplateItem[] = [
  { kitId: 'kit-test', productId: 'balm', quantity: 1 },
  { kitId: 'kit-test', productId: 'mouthwash', quantity: 2 },
  { kitId: 'other-kit', productId: 'cream', quantity: 9 },
];

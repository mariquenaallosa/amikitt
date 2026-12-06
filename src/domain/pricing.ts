import type { Money, Product } from './types';

export function productPrice(product: Product): Money {
  return product.price;
}

export interface CustomKitLine {
  productId: string;
  quantity: number;
  variantId?: string;
}

/** Business rule 2: custom kit price = sum of chosen products, no box fee. */
export function customKitTotal(lines: CustomKitLine[], products: Product[]): Money {
  const byId = new Map(products.map((p) => [p.id, p]));
  return lines.reduce((sum, line) => {
    const product = byId.get(line.productId);
    if (!product) throw new Error(`Unknown product in kit: ${line.productId}`);
    return sum + productPrice(product) * line.quantity;
  }, 0);
}

/** Formats integer pesos as es-AR currency text, for example "$15.000". */
export function formatARS(amount: Money): string {
  const digits = Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `$${digits}`;
}

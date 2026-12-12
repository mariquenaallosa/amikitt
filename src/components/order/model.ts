import { productPrice } from '../../domain';
import type { CustomKitLine, KitTemplate, KitTemplateItem, Order, Product } from '../../domain';

export interface SummaryLine {
  key: string;
  name: string;
  quantity: number;
  /** Only shown for custom kits, where the total is the sum of the lines. */
  unitPrice?: number;
  example?: boolean;
  /** The option (aroma, flavour, shade) the customer chose for this line, when they chose one. */
  variant?: string;
}

export interface SummaryBox {
  key: string;
  title: string;
  price: number;
  dedication?: string;
  /** Personalized-box product lines. Predefined kits display as one item (no lines). */
  lines?: SummaryLine[];
}

export interface SummaryModel {
  kind: 'kit' | 'custom';
  title: string;
  boxes?: SummaryBox[];
  lines: SummaryLine[];
  total: number;
}

const MISSING_PRODUCT = 'Producto que ya no está';

function byId(products: Product[]): Map<string, Product> {
  return new Map(products.map((p) => [p.id, p]));
}

/** A pre-designed kit: fixed price, recipe lines without prices. */
export function summaryFromKit(kit: KitTemplate, recipe: KitTemplateItem[], products: Product[]): SummaryModel {
  const lookup = byId(products);
  return {
    kind: 'kit',
    title: kit.name,
    total: kit.price,
    lines: recipe
      .filter((item) => item.kitId === kit.id)
      .map((item) => {
        const product = lookup.get(item.productId);
        return {
          key: item.productId,
          name: product?.name ?? MISSING_PRODUCT,
          quantity: item.quantity,
          example: product?.example,
        };
      }),
  };
}

/**
 * A custom kit: total is the sum of the lines. Unknown or priceless products are
 * kept in the list (so the customer sees them) but add nothing to the total.
 */
export function summaryFromLines(lines: CustomKitLine[], products: Product[]): SummaryModel {
  const lookup = byId(products);
  let total = 0;
  const rows = lines.map((line): SummaryLine => {
    const product = lookup.get(line.productId);
    const unitPrice = product && product.variants.length > 0 ? productPrice(product) : undefined;
    if (unitPrice !== undefined) total += unitPrice * line.quantity;
    return {
      key: `${line.productId}:${line.variantId ?? ''}`,
      name: product?.name ?? MISSING_PRODUCT,
      quantity: line.quantity,
      unitPrice,
      example: product?.example,
      variant: product?.variants.find((candidate) => candidate.id === line.variantId)?.label,
    };
  });
  return { kind: 'custom', title: 'Kit armado por vos', lines: rows, total };
}

/**
 * Several predefined kits in one order: every physical box keeps its fixed
 * price and dedication, while product quantities aggregate for stock/summary.
 */
export function summaryFromKits(
  boxes: { kit: KitTemplate; dedication?: string }[],
  kitItems: KitTemplateItem[],
  products: Product[],
): SummaryModel {
  const lookup = byId(products);
  const quantities = new Map<string, number>();
  for (const { kit } of boxes) {
    for (const item of kitItems.filter((candidate) => candidate.kitId === kit.id)) {
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    }
  }
  return {
    kind: 'kit',
    title: 'Kits elegidos',
    boxes: boxes.map(({ kit, dedication }, index) => {
      const trimmed = dedication?.replace(/\r\n?/g, '\n').trim();
      return {
        key: `${kit.id}-${index}`,
        title: kit.name,
        price: kit.price,
        ...(trimmed ? { dedication: trimmed } : {}),
      };
    }),
    lines: [...quantities.entries()].map(([productId, quantity]) => {
      const product = lookup.get(productId);
      return { key: productId, name: product?.name ?? MISSING_PRODUCT, quantity, example: product?.example };
    }),
    total: boxes.reduce((sum, { kit }) => sum + kit.price, 0),
  };
}

/** Predefined boxes plus one personalized box in a single mixed order. */
export function summaryFromMixed(
  boxes: { kit: KitTemplate; dedication?: string }[],
  kitItems: KitTemplateItem[],
  customLines: CustomKitLine[],
  products: Product[],
  customDedication?: string,
): SummaryModel {
  const kitsModel = summaryFromKits(boxes, kitItems, products);
  const customModel = summaryFromLines(customLines, products);
  const dedication = customDedication?.replace(/\r\n?/g, '\n').trim();
  return {
    kind: 'kit',
    title: 'Pedido mixto',
    boxes: [
      ...(kitsModel.boxes ?? []),
      { key: 'custom', title: 'Kit personalizado', price: customModel.total, ...(dedication ? { dedication } : {}), lines: customModel.lines },
    ],
    lines: [...kitsModel.lines, ...customModel.lines],
    total: kitsModel.total + customModel.total,
  };
}

/** A saved order, for the confirmation page. The order's own total wins. */
export function summaryFromOrder(order: Order, products: Product[]): SummaryModel {
  const lookup = byId(products);
  const predefinedBoxes = order.kitBoxes && order.kitBoxes.length > 0
    ? [...order.kitBoxes]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((box) => ({ key: `${box.kitTemplateId}-${box.sortOrder}`, title: box.kitName, price: box.kitPrice, ...(box.dedication ? { dedication: box.dedication } : {}) }))
    : undefined;
  const boxes = predefinedBoxes || order.customTotal !== undefined
    ? [
        ...(predefinedBoxes ?? []),
        ...(order.customTotal !== undefined ? [{ key: 'custom', title: 'Kit personalizado', price: order.customTotal, ...(order.dedication ? { dedication: order.dedication } : {}) }] : []),
      ]
    : undefined;
  return {
    kind: order.kind,
    title: order.customTotal !== undefined ? 'Pedido mixto' : boxes ? 'Kits elegidos' : order.kind === 'kit' ? (order.kitName ?? 'Kit armado') : 'Kit armado por vos',
    boxes,
    total: order.total,
    lines: order.items.flatMap((item) => orderLines(item, lookup.get(item.productId)?.example)),
  };
}

/**
 * One line per variant the customer chose; units nobody chose a variant for stay in a line of their own.
 * Variants the system or the team assigned are not shown as the customer's.
 */
function orderLines(item: Order['items'][number], example: boolean | undefined): SummaryLine[] {
  const chosen = (item.assignments ?? []).filter((assignment) => assignment.selectedBy === 'customer');
  if (chosen.length === 0) {
    return [{ key: item.productId, name: item.productName, quantity: item.quantity, example }];
  }
  const lines: SummaryLine[] = chosen.map((assignment) => ({
    key: `${item.productId}:${assignment.variantId}`,
    name: item.productName,
    quantity: assignment.quantity,
    example,
    variant: assignment.variantLabel,
  }));
  const rest = item.quantity - chosen.reduce((sum, assignment) => sum + assignment.quantity, 0);
  if (rest > 0) lines.push({ key: item.productId, name: item.productName, quantity: rest, example });
  return lines;
}

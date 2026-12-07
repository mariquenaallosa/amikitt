import { useCallback, useEffect, useMemo, useState } from 'react';
import { createAdminRepository } from '../../data';
import type { Repository } from '../../data/repository';
import type { KitTemplate, KitTemplateItem, Order, Product, StockMovement } from '../../domain';

export interface AdminData {
  products: Product[];
  kits: KitTemplate[];
  kitItems: KitTemplateItem[];
  orders: Order[];
  movements: StockMovement[];
  /** Spanish messages for the areas that failed to load; the other areas keep their data. */
  errors: { catalog?: string; orders?: string; movements?: string };
}

const message = (area: string, error: unknown): string =>
  `No pudimos cargar ${area}${error instanceof Error && 'status' in error ? ` (error ${(error as { status: number }).status})` : ''}. Probá de nuevo.`;

/**
 * Loads each admin area independently, so a failing area (for example stock movements, which are not
 * served yet) never empties the others. Refreshes after every action (reload) and when the tab regains focus.
 */
export function useAdminData(): { repo: Repository; data: AdminData | null; reload: () => Promise<void> } {
  const repo = useMemo(() => createAdminRepository(), []);
  const [data, setData] = useState<AdminData | null>(null);

  const reload = useCallback(async () => {
    repo.invalidate();
    const [catalog, orders, movements] = await Promise.allSettled([
      Promise.all([repo.listProducts(), repo.listKits(), repo.listKitItems()]),
      repo.listOrders(),
      repo.listStockMovements(),
    ]);
    setData((previous) => ({
      products: catalog.status === 'fulfilled' ? catalog.value[0] : (previous?.products ?? []),
      kits: catalog.status === 'fulfilled' ? catalog.value[1] : (previous?.kits ?? []),
      kitItems: catalog.status === 'fulfilled' ? catalog.value[2] : (previous?.kitItems ?? []),
      orders: orders.status === 'fulfilled' ? orders.value : (previous?.orders ?? []),
      movements: movements.status === 'fulfilled' ? movements.value : (previous?.movements ?? []),
      errors: {
        ...(catalog.status === 'rejected' && { catalog: message('el catálogo', catalog.reason) }),
        ...(orders.status === 'rejected' && { orders: message('los pedidos', orders.reason) }),
        ...(movements.status === 'rejected' && { movements: message('el historial de stock', movements.reason) }),
      },
    }));
  }, [repo]);

  useEffect(() => {
    void reload();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reload]);

  return { repo, data, reload };
}

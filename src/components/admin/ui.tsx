import type { Order, OrderStatus } from '../../domain';
import { isReserved, ORDER_STATUS_LABEL } from '../../domain';

export function StatusBadge({ status }: { status: OrderStatus }) {
  return (
    <span className="ad-badge" data-status={status}>
      {ORDER_STATUS_LABEL[status]}
    </span>
  );
}

/** Marks orders that are holding stock. */
export function ReservedTag({ order }: { order: Order }) {
  if (!isReserved(order)) return null;
  return (
    <span className="ad-badge" data-tone="info">
      Reservado
    </span>
  );
}

export type Notice = { kind: 'ok' | 'error'; text: string } | null;

/** Polite live region for outcomes; always rendered so screen readers pick up changes. */
export function Live({ notice }: { notice: Notice }) {
  return (
    <p className="ad-live" role="status" aria-live="polite" data-kind={notice?.kind}>
      {notice?.text ?? ''}
    </p>
  );
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
}

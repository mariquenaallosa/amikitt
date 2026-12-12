import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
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

/** Client-side list pagination: Anterior/Siguiente + position, hidden when a single page is not needed beyond a count note. */
export function Pagination({
  page,
  totalPages,
  total,
  onPage,
}: {
  page: number;
  totalPages: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (total === 0) return null;
  if (totalPages <= 1) return <p className="ad-hint">Mostrando {total} elementos.</p>;
  return (
    <nav className="ad-pagination" aria-label="Paginación">
      <button type="button" className="ad-btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        ← Anterior
      </button>
      <span>
        Página {page} de {totalPages} · {total} elementos
      </span>
      <button type="button" className="ad-btn" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
        Siguiente →
      </button>
    </nav>
  );
}

/** Kebab menu for secondary row actions; closes on outside click, Escape, or choosing an item. */
export function ActionMenu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="ad-menu" ref={ref}>
      <button
        type="button"
        className="ad-btn ad-menu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">
          <circle cx="12" cy="5" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="12" cy="19" r="1.8" />
        </svg>
      </button>
      {open && (
        <div
          className="ad-menu-panel"
          role="menu"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('button')) setOpen(false);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
}

import { useEffect, useState } from 'react';
import { createRepository } from '../../data';
import { ApiError } from '../../data/api';
import { fetchConfirmation } from '../../data/apiRepository';
import { shouldAutoOpenWhatsApp } from '../../data/orderFlow';
import { browserStorage } from '../../data/repository';
import { WHATSAPP_PHONE } from '../../config';
import { buildWhatsAppMessage, whatsappUrl } from '../../domain';
import type { Order } from '../../domain';
import { ChatIcon } from '../builder/icons';
import { OrderSummary } from './OrderSummary';
import { summaryFromOrder } from './model';
import type { SummaryModel } from './model';
import './order.css';

type View =
  | { state: 'loading' }
  | { state: 'unknown'; reason: 'missing-token' | 'not-found' | 'error' }
  | { state: 'found'; order: Order; model: SummaryModel };

/** Delay before WhatsApp opens by itself, so the customer sees the confirmation first. */
const AUTO_OPEN_DELAY_MS = 1500;

const PAYMENT_LABEL = { transfer: 'Transferencia', cash: 'Efectivo' } as const;

export default function ConfirmationPage() {
  const [view, setView] = useState<View>({ state: 'loading' });
  const [status, setStatus] = useState('');

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token') ?? '';
    const autoOpen = params.get('open') === '1';
    // Drop ?open so sharing or reloading the page never re-triggers the handoff.
    if (autoOpen) window.history.replaceState(null, '', `${window.location.pathname}?token=${encodeURIComponent(token)}`);

    (async () => {
      if (!token) {
        setView({ state: 'unknown', reason: 'missing-token' });
        return;
      }
      const repository = createRepository();
      const order = await fetchConfirmation('/api', token);
      if (cancelled) return;
      const products = await repository.listProducts();
      if (cancelled) return;
      setView({ state: 'found', order, model: summaryFromOrder(order, products) });

      if (autoOpen) {
        timer = window.setTimeout(() => {
          if (!shouldAutoOpenWhatsApp(browserStorage(), order.code)) return;
          setStatus('Abriendo WhatsApp…');
          window.location.assign(whatsappUrl(WHATSAPP_PHONE, buildWhatsAppMessage(order)));
        }, AUTO_OPEN_DELAY_MS);
      }
    })().catch((error: unknown) => {
      if (cancelled) return;
      const notFound = error instanceof ApiError && (error.status === 404 || error.status === 400);
      setView({ state: 'unknown', reason: notFound ? 'not-found' : 'error' });
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  if (view.state === 'loading') {
    return (
      <div className="order container">
        <header className="order-header">
          <span className="order-eyebrow">Estado del pedido</span>
          <h1 className="order-title">Tu pedido</h1>
        </header>
        <p className="order-loading" role="status">
          Buscando tu pedido…
        </p>
      </div>
    );
  }

  if (view.state === 'unknown') {
    const help = 'Hola AmiKit! Hice un pedido y quiero consultar por él.';
    const explanation = {
      'missing-token': 'Falta el enlace de confirmación del pedido.',
      'not-found': 'No encontramos un pedido con ese enlace de confirmación.',
      error: 'No pudimos cargar tu pedido. Revisá tu conexión y recargá la página.',
    }[view.reason];
    return (
      <div className="order container">
        <header className="order-header">
          <span className="order-eyebrow">Consulta de pedido</span>
          <h1 className="order-title">No encontramos ese pedido</h1>
        </header>
        <div className="order-state">
          <p>
            {explanation} Si ya hiciste el pedido, escribinos por WhatsApp con tu código y lo vemos enseguida.
          </p>
          <div className="order-state-actions">
            <a className="btn btn-primary" href={whatsappUrl(WHATSAPP_PHONE, help)} rel="noopener">
              <ChatIcon />
              <span>Escribinos por WhatsApp</span>
            </a>
            <a className="btn btn-outline" href="/">
              Ir al inicio
            </a>
          </div>
        </div>
      </div>
    );
  }

  const { order, model } = view;
  const waHref = whatsappUrl(WHATSAPP_PHONE, buildWhatsAppMessage(order));

  return (
    <div className="order container">
      <header className="order-header confirm-header">
        <span className="order-eyebrow confirm-celebration">🎉 ¡Pedido registrado!</span>
        <h1 className="order-title">Tu pedido está listo para confirmar</h1>
        <p className="order-lead">
          Falta el último paso: mandanos el mensaje por WhatsApp para confirmarlo y coordinar la entrega.
        </p>
      </header>

      <div className="confirm-layout">
        <div className="confirm-main">
          <div className="confirm-code-card">
            <p className="confirm-code-label" id="codigo-label">
              Tu código de pedido
            </p>
            <p className="confirm-code num" aria-labelledby="codigo-label">
              {order.code}
            </p>
          </div>

          <div className="confirm-handoff">
            <p className="confirm-handoff-text">
              Falta un paso: mandanos el mensaje por WhatsApp. Ya está escrito, con tu pedido y tu código.
            </p>
            <a className="btn btn-primary confirm-wa" href={waHref} rel="noopener">
              <ChatIcon />
              <span>Abrir WhatsApp para confirmar</span>
            </a>
            <p className="confirm-wa-note" role="status" aria-live="polite">
              {status || 'Se abre solo en un momento. Si no pasa, tocá el botón.'}
            </p>
          </div>

          <div className="confirm-card confirm-steps-card">
            <h2 className="confirm-next-title">Qué pasa ahora</h2>
            <ol className="confirm-next">
              <li>Mandás el mensaje por WhatsApp. Sin ese mensaje no sabemos que querés el kit.</li>
              <li>
                Nuestro equipo valida tu pedido y te confirma por WhatsApp
                {order.fulfillment === 'delivery' ? ', junto con el costo del envío' : ''}.
              </li>
              <li>Cuando lo confirmamos, apartamos los productos para tu kit y lo preparamos.</li>
            </ol>
            <p className="confirm-pending">
              Hasta que lo confirmemos, tu pedido queda pendiente y los productos todavía no están reservados.
            </p>
          </div>

          <div className="confirm-card confirm-data-card">
            <h2 className="confirm-data-title">Datos del pedido</h2>
            <dl className="confirm-data">
              <div>
                <dt>Nombre</dt>
                <dd>{order.customerName}</dd>
              </div>
              <div>
                <dt>Entrega</dt>
                <dd>
                  {order.fulfillment === 'delivery' ? `Envío a ${order.address ?? ''} (a coordinar)` : 'Retiro en Posadas'}
                </dd>
              </div>
              <div>
                <dt>Pago</dt>
                <dd>{PAYMENT_LABEL[order.paymentMethod]}</dd>
              </div>
              {order.dedication && (
                <div>
                  <dt>Dedicatoria</dt>
                  <dd className="confirm-dedication">{order.dedication}</dd>
                </div>
              )}
            </dl>
          </div>

          <p className="confirm-home">
            <a className="btn btn-outline" href="/">
              Volver al inicio
            </a>
          </p>
        </div>

        <div className="order-side">
          <OrderSummary model={model} />
        </div>
      </div>
    </div>
  );
}

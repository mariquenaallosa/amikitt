import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createRepository } from '../../data';
import { ApiError } from '../../data/api';
import { getCartBoxes, setKitBoxDedication } from '../../data/cart';
import { clearProfile, getProfile, setProfile } from '../../data/customerProfile';
import { getDraft } from '../../data/draft';
import { placeOrder, tooManyOrdersMessage } from '../../data/orderFlow';
import { browserStorage } from '../../data/repository';
import type { StorageLike } from '../../data/repository';
import {
  DEDICATION_MAX,
  aggregateLines,
  describeShortages,
  findShortages,
  guardSubmit,
  validateOrderForm,
} from '../../domain';
import { WHATSAPP_PHONE } from '../../config';
import { buildWhatsAppMessage, whatsappUrl } from '../../domain';
import type { CheckoutSource, CustomKitLine, FormErrors, FormField, Order, OrderFormValues, Shortage } from '../../domain';
import { AlertIcon, ChatIcon } from '../builder/icons';
import { OrderSummary } from './OrderSummary';
import { summaryFromKit, summaryFromKits, summaryFromLines, summaryFromMixed } from './model';
import type { SummaryModel } from './model';
import './order.css';

type Source = CheckoutSource;

type View =
  | { state: 'loading' }
  | { state: 'no-source' }
  | { state: 'unknown-kit' }
  | { state: 'empty-draft' }
  | { state: 'replayed'; order: Order }
  | { state: 'ready'; source: Source; model: SummaryModel; customLines?: CustomKitLine[] }
  | { state: 'blocked'; source: Source; model: SummaryModel; shortages: Shortage[]; customLines?: CustomKitLine[] };

const CHECKOUT_MESSAGES: Record<string, string> = {
  maintenance: 'Estamos haciendo mejoras en el sitio. Probá de nuevo en unos minutos.',
  rate_limited: 'Hubo demasiados intentos. Esperá un momento y probá de nuevo.',
};

const EMPTY_FORM: OrderFormValues = {
  customerName: '',
  fulfillment: '',
  address: '',
  dedication: '',
  paymentMethod: '',
};

const FIELD_FOCUS_ID: Record<FormField, string> = {
  customerName: 'f-name',
  fulfillment: 'f-fulfillment-pickup',
  address: 'f-address',
  dedication: 'f-dedication',
  paymentMethod: 'f-payment-transfer',
};

const FIELD_ORDER: FormField[] = ['customerName', 'fulfillment', 'address', 'paymentMethod', 'dedication'];

function describedBy(...ids: (string | false | undefined)[]): string | undefined {
  const list = ids.filter(Boolean).join(' ');
  return list || undefined;
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="field-error">
      <AlertIcon />
      <span>{message}</span>
    </p>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <div className="order-state">{children}</div>;
}

export default function OrderPage() {
  const [view, setView] = useState<View>({ state: 'loading' });
  const [values, setValues] = useState<OrderFormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [hasProfile, setHasProfile] = useState(false);
  const [status, setStatus] = useState('');
  const [customDedication, setCustomDedication] = useState('');
  const storageRef = useRef<StorageLike | null>(null);
  const lastAttemptRef = useRef<number | null>(null);
  const honeypotRef = useRef<HTMLInputElement>(null);
  const blockedRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let cancelled = false;
    const storage = browserStorage();
    storageRef.current = storage;

    const profile = getProfile(storage);
    if (profile) {
      setHasProfile(true);
      setValues((previous) => ({
        ...previous,
        customerName: profile.customerName ?? '',
        fulfillment: profile.fulfillment ?? '',
        address: profile.address ?? '',
        paymentMethod: profile.paymentMethod ?? '',
      }));
    }

    const params = new URLSearchParams(window.location.search);
    const kitId = params.get('kit');
    const cartBoxes = getCartBoxes(storage);
    const draftLines = aggregateLines(getDraft(storage)?.lines ?? []);
    // Unified resolution: the entry param is only a hint (except legacy ?kit=);
    // whatever is actually stored (predefined boxes and/or the custom draft) wins.
    const wantsMixed = !kitId && cartBoxes.length > 0 && draftLines.length > 0;
    const wantsCart = !kitId && !wantsMixed && cartBoxes.length > 0;
    const wantsCustom = !kitId && !wantsMixed && !wantsCart && draftLines.length > 0;

    (async () => {
      if (!kitId && !wantsCustom && !wantsCart && !wantsMixed) {
        if (!cancelled) setView({ state: 'no-source' });
        return;
      }
      const repository = createRepository();
      const products = await repository.listProducts();

      if ((wantsCart || wantsMixed) && !kitId) {
        if (cartBoxes.length === 0) {
          if (!cancelled) setView({ state: 'no-source' });
          return;
        }
        const kitsById = new Map<string, Awaited<ReturnType<typeof repository.getKit>>>();
        const entries: { kit: NonNullable<Awaited<ReturnType<typeof repository.getKit>>>; dedication?: string }[] = [];
        for (const box of cartBoxes) {
          const kit = kitsById.get(box.kitId) ?? (await repository.getKit(box.kitId));
          if (!kit || !kit.active) {
            if (!cancelled) setView({ state: 'unknown-kit' });
            return;
          }
          kitsById.set(box.kitId, kit);
          entries.push({ kit, dedication: box.dedication });
        }
        const distinctKitIds = [...new Set(entries.map(({ kit }) => kit.id))];
        const kitItems = (await Promise.all(distinctKitIds.map((id) => repository.listKitItems(id)))).flat();
        const model = wantsMixed ? summaryFromMixed(entries, kitItems, draftLines, products) : summaryFromKits(entries, kitItems, products);
        const expanded = entries.flatMap(({ kit }) => kitItems.filter((item) => item.kitId === kit.id).map((item) => ({ productId: item.productId, quantity: item.quantity })));
        const shortages = findShortages(wantsMixed ? aggregateLines([...expanded, ...draftLines]) : aggregateLines(expanded), products);
        const source: Source = wantsMixed ? { type: 'mixed', boxes: cartBoxes } : { type: 'kits', boxes: cartBoxes };
        if (!cancelled) setView(shortages.length ? { state: 'blocked', source, model, shortages, customLines: wantsMixed ? draftLines : undefined } : { state: 'ready', source, model, customLines: wantsMixed ? draftLines : undefined });
        return;
      }

      if (kitId) {
        const kit = await repository.getKit(kitId);
        if (!kit || !kit.active) {
          if (!cancelled) setView({ state: 'unknown-kit' });
          return;
        }
        const recipe = await repository.listKitItems(kit.id);
        const model = summaryFromKit(kit, recipe, products);
        const shortages = findShortages(
          recipe.map((r) => ({ productId: r.productId, quantity: r.quantity })),
          products,
        );
        const source: Source = { type: 'kit', kitId: kit.id };
        if (!cancelled) setView(shortages.length ? { state: 'blocked', source, model, shortages } : { state: 'ready', source, model });
        return;
      }

      const lines = aggregateLines(getDraft(storage)?.lines ?? []);
      if (lines.length === 0) {
        if (!cancelled) setView({ state: 'empty-draft' });
        return;
      }
      const model = summaryFromLines(lines, products);
      const shortages = findShortages(lines, products);
      const source: Source = { type: 'custom' };
      if (!cancelled) setView(shortages.length ? { state: 'blocked', source, model, shortages } : { state: 'ready', source, model });
    })().catch(() => {
      if (!cancelled) setView({ state: 'no-source' });
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Move focus to the explanation when stock runs out at submit time.
  useEffect(() => {
    if (view.state === 'blocked') blockedRef.current?.focus();
  }, [view.state]);

  const update = (field: keyof OrderFormValues, value: string) => {
    setValues((previous) => ({ ...previous, [field]: value }));
    // Once the form showed errors, re-check them as the customer fixes each one.
    if (Object.keys(errors).length > 0) {
      const result = validateOrderForm({ ...values, [field]: value });
      setErrors(pick(result.ok ? {} : result.errors, Object.keys(errors) as FormField[]));
    }
  };

  const updateBoxDedication = (index: number, value: string) => {
    setKitBoxDedication(storageRef.current, index, value);
    setView((previous) => {
      if (!(previous.state === 'ready' || previous.state === 'blocked') || (previous.source.type !== 'kits' && previous.source.type !== 'mixed')) return previous;
      const boxes = previous.source.boxes.map((box, position) => (position === index ? { kitId: box.kitId, ...(value ? { dedication: value } : {}) } : box));
      const trimmed = value.replace(/\r\n?/g, '\n').trim();
      const modelBoxes = previous.model.boxes?.map((box, position) => {
        if (position !== index) return box;
        const { dedication: _old, ...rest } = box;
        return trimmed ? { ...rest, dedication: trimmed } : rest;
      });
      return { ...previous, source: { ...previous.source, boxes }, model: { ...previous.model, boxes: modelBoxes } };
    });
  };

  const updateCustomDedication = (value: string) => {
    setCustomDedication(value);
    const trimmed = value.replace(/\r\n?/g, '\n').trim();
    setView((previous) => {
      if (!(previous.state === 'ready' || previous.state === 'blocked') || !previous.model.boxes) return previous;
      return {
        ...previous,
        model: {
          ...previous.model,
          boxes: previous.model.boxes.map((box) => {
            if (box.key !== 'custom') return box;
            const { dedication: _old, ...rest } = box;
            return trimmed ? { ...rest, dedication: trimmed } : rest;
          }),
        },
      };
    });
  };

  const forgetMe = () => {
    clearProfile(storageRef.current);
    setHasProfile(false);
    setValues(EMPTY_FORM);
    setErrors({});
    setStatus('Borramos tus datos de este dispositivo.');
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (view.state !== 'ready' || submitting) return;

    // The honeypot is checked first and silently: a bot gets no hint of what failed.
    const honeypot = honeypotRef.current?.value ?? '';
    if (!guardSubmit({ honeypot, lastAttemptAt: null, now: Date.now() }).allowed) return;

    const result = validateOrderForm(values);
    if (!result.ok) {
      setErrors(result.errors);
      setStatus('');
      const first = FIELD_ORDER.find((field) => result.errors[field]);
      if (first) document.getElementById(FIELD_FOCUS_ID[first])?.focus();
      return;
    }

    // Rate guard only counts attempts that are really going out, so fixing a typo is never "too fast".
    const now = Date.now();
    const guard = guardSubmit({ honeypot, lastAttemptAt: lastAttemptRef.current, now });
    if (!guard.allowed) {
      if (guard.reason === 'too_fast') setStatus('Un momento: ya estamos enviando tu pedido. Probá de nuevo en un segundo.');
      return;
    }
    lastAttemptRef.current = now;
    setErrors({});
    setSubmitting(true);
    setStatus('Guardando tu pedido…');

    try {
      const storage = storageRef.current;
      const sourceToSend: Source = view.source.type === 'mixed'
        ? { ...view.source, dedication: customDedication.replace(/\r\n?/g, '\n').trim() || undefined }
        : view.source;
      const outcome = await placeOrder({ repo: createRepository(), storage, source: sourceToSend, input: result.value });

      if (!outcome.ok) {
        setSubmitting(false);
        setStatus('');
        if (outcome.reason === 'shortage') {
          setView({ state: 'blocked', source: view.source, model: view.model, shortages: outcome.shortages, customLines: view.customLines });
        } else if (outcome.reason === 'maintenance') {
          setStatus(CHECKOUT_MESSAGES.maintenance);
        } else {
          setView({ state: view.source.type === 'custom' ? 'empty-draft' : 'unknown-kit' });
        }
        return;
      }

      setProfile(storageRef.current, {
        customerName: result.value.customerName,
        fulfillment: result.value.fulfillment,
        address: values.address.trim() || undefined,
        paymentMethod: result.value.paymentMethod,
      });
      // Same-tab navigation: the confirmation page owns the WhatsApp handoff.
      if (outcome.replayed || !outcome.confirmationToken) {
        // The first response was lost: the token cannot be recovered, so show the existing order and let the customer open WhatsApp.
        setSubmitting(false);
        setStatus('');
        setView({ state: 'replayed', order: outcome.order });
        return;
      }
      window.location.assign(`/pedido/confirmado?token=${encodeURIComponent(outcome.confirmationToken)}&open=1`);
    } catch (error) {
      setSubmitting(false);
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'too_many_orders') {
        setStatus(tooManyOrdersMessage((error as ApiError).details));
        return;
      }
      setStatus(CHECKOUT_MESSAGES[code] ?? 'No pudimos guardar tu pedido. Probá de nuevo; si sigue igual, escribinos por WhatsApp.');
    }
  };

  const renderHeader = (subtitle?: string, title = 'Tu pedido') => (
    <header className="order-header">
      <span className="order-eyebrow">Paso final</span>
      <h1 className="order-title">{title}</h1>
      {subtitle && <p className="order-lead">{subtitle}</p>}
    </header>
  );

  if (view.state === 'loading') {
    return (
      <div className="order container">
        {renderHeader('Cargando los datos de tu pedido…')}
        <p className="order-loading" role="status">
          Cargando tu pedido…
        </p>
      </div>
    );
  }

  if (view.state === 'replayed') {
    return (
      <div className="order container">
        {renderHeader()}
        <Notice>
          <h2>Ya recibimos tu pedido</h2>
          <p>
            Tu pedido ya estaba registrado con el código <strong className="num">{view.order.code}</strong>. No lo duplicamos. Para confirmarlo,
            mandanos el mensaje por WhatsApp.
          </p>
          <div className="order-state-actions">
            <a className="btn btn-primary" href={whatsappUrl(WHATSAPP_PHONE, buildWhatsAppMessage(view.order))} rel="noopener">
              <ChatIcon />
              <span>Abrir WhatsApp para confirmar</span>
            </a>
            <a className="btn btn-outline" href="/">
              Ir al inicio
            </a>
          </div>
        </Notice>
      </div>
    );
  }

  if (view.state === 'no-source' || view.state === 'unknown-kit' || view.state === 'empty-draft') {
    const copy = {
      'no-source': {
        title: 'Todavía no elegiste nada',
        text: 'Para hacer un pedido, elegí un kit armado o armá el tuyo.',
      },
      'unknown-kit': {
        title: 'Ese kit ya no está',
        text: 'No encontramos el kit que elegiste. Mirá los kits disponibles o armá uno a tu gusto.',
      },
      'empty-draft': {
        title: 'Tu caja está vacía',
        text: 'No encontramos productos en tu kit. Armalo de nuevo y volvé acá para pedirlo.',
      },
    }[view.state];
    return (
      <div className="order container">
        {renderHeader()}
        <Notice>
          <h2>{copy.title}</h2>
          <p>{copy.text}</p>
          <div className="order-state-actions">
            <a className="btn btn-primary" href="/armar">
              Armá tu kit
            </a>
            <a className="btn btn-outline" href="/kits">
              Ver kits armados
            </a>
          </div>
        </Notice>
      </div>
    );
  }

  const { model, source } = view;
  const isCustom = source.type === 'custom';
  const isMulti = source.type === 'kits' || source.type === 'mixed';
  const isMixed = source.type === 'mixed';
  const actions = isCustom ? (
    <a className="receipt-link" href="/armar">
      Editar mi kit
    </a>
  ) : isMulti ? undefined : (
    <a className="receipt-link" href="/kits">
      Elegir otro kit
    </a>
  );

  const errorCount = Object.keys(errors).length;
  const dedicationLength = values.dedication.replace(/\r\n?/g, '\n').trim().length;
  // The WhatsApp handoff only happens for a valid order: keep the submit
  // disabled until every required field passes the same domain validation
  // that onSubmit re-checks (name, fulfillment, address if delivery, payment).
  const requiredComplete = validateOrderForm(values).ok;

  return (
    <div className="order container">
      {renderHeader(
        view.state === 'blocked'
          ? 'Revisá tu kit antes de seguir.'
          : 'Revisá el resumen, elegí entrega y pago, y enviá el pedido por WhatsApp.',
        view.state === 'blocked' ? 'Tu pedido' : 'Completá tu pedido',
      )}

      <div className="order-layout">
        <div className="order-side">
          <OrderSummary model={model} actions={actions} showBoxDedications={false} />
        </div>

        {view.state === 'blocked' ? (
          <Notice>
            <h2 ref={blockedRef} tabIndex={-1}>
              Ya no hay stock de todo
            </h2>
            <p role="alert">
              Mientras mirabas, se agotó parte de este kit: {describeShortages(view.shortages)}. No guardamos el pedido.
            </p>
            <div className="order-state-actions">
              {isCustom ? (
                <a className="btn btn-primary" href="/armar">
                  Editar mi kit
                </a>
              ) : isMulti ? (
                <a className="btn btn-primary" href="/kits">
                  Elegir otros kits
                </a>
              ) : (
                <>
                  <a className="btn btn-primary" href={`/armar?base=${source.kitId}`}>
                    Armar uno parecido
                  </a>
                  <a className="btn btn-outline" href="/kits">
                    Ver otros kits
                  </a>
                </>
              )}
            </div>
          </Notice>
        ) : (
          <form className="order-form" onSubmit={onSubmit} noValidate aria-describedby="form-status">
            <div
              id="form-status"
              className="form-status"
              role="status"
              aria-live="polite"
              aria-atomic="true"
              data-error={errorCount > 0 ? 'true' : undefined}
            >
              {errorCount > 0
                ? `Revisá ${errorCount === 1 ? 'el dato marcado' : `los ${errorCount} datos marcados`} para poder enviar tu pedido.`
                : status}
            </div>

            <div className="field">
              <label htmlFor="f-name">
                Tu nombre <span className="req">(obligatorio)</span>
              </label>
              <input
                id="f-name"
                name="name"
                type="text"
                autoComplete="name"
                value={values.customerName}
                onChange={(e) => update('customerName', e.target.value)}
                aria-invalid={errors.customerName ? true : undefined}
                aria-describedby={describedBy(errors.customerName && 'f-name-error')}
              />
              <FieldError id="f-name-error" message={errors.customerName} />
            </div>

            <fieldset
              className="field choice-group"
              aria-describedby={describedBy(errors.fulfillment && 'f-fulfillment-error')}
            >
              <legend>
                ¿Cómo lo recibís? <span className="req">(obligatorio)</span>
              </legend>
              <label className="choice" htmlFor="f-fulfillment-pickup">
                <input
                  id="f-fulfillment-pickup"
                  type="radio"
                  name="fulfillment"
                  value="pickup"
                  checked={values.fulfillment === 'pickup'}
                  onChange={() => update('fulfillment', 'pickup')}
                />
                <span>
                  <strong>Retiro en Posadas</strong>
                  <small>Coordinamos el lugar y el horario por WhatsApp.</small>
                </span>
              </label>
              <label className="choice" htmlFor="f-fulfillment-delivery">
                <input
                  id="f-fulfillment-delivery"
                  type="radio"
                  name="fulfillment"
                  value="delivery"
                  checked={values.fulfillment === 'delivery'}
                  onChange={() => update('fulfillment', 'delivery')}
                />
                <span>
                  <strong>Envío a domicilio</strong>
                  <small>Solo en Posadas. El costo se acuerda por WhatsApp.</small>
                </span>
              </label>
              <FieldError id="f-fulfillment-error" message={errors.fulfillment} />
            </fieldset>

            {values.fulfillment === 'delivery' && (
              <div className="field">
                <label htmlFor="f-address">
                  Dirección en Posadas <span className="req">(obligatorio)</span>
                </label>
                <input
                  id="f-address"
                  name="address"
                  type="text"
                  autoComplete="street-address"
                  value={values.address}
                  onChange={(e) => update('address', e.target.value)}
                  aria-invalid={errors.address ? true : undefined}
                  aria-describedby={describedBy(errors.address && 'f-address-error')}
                />
                <FieldError id="f-address-error" message={errors.address} />
              </div>
            )}

            <fieldset
              className="field choice-group"
              aria-describedby={describedBy('f-payment-hint', errors.paymentMethod && 'f-payment-error')}
            >
              <legend>
                ¿Cómo pagás? <span className="req">(obligatorio)</span>
              </legend>
              <p id="f-payment-hint" className="hint">
                El pago se coordina por WhatsApp al confirmar el pedido; no se paga en el sitio.
              </p>
              <label className="choice" htmlFor="f-payment-transfer">
                <input
                  id="f-payment-transfer"
                  type="radio"
                  name="payment"
                  value="transfer"
                  checked={values.paymentMethod === 'transfer'}
                  onChange={() => update('paymentMethod', 'transfer')}
                />
                <span>
                  <strong>Transferencia</strong>
                </span>
              </label>
              <label className="choice" htmlFor="f-payment-cash">
                <input
                  id="f-payment-cash"
                  type="radio"
                  name="payment"
                  value="cash"
                  checked={values.paymentMethod === 'cash'}
                  onChange={() => update('paymentMethod', 'cash')}
                />
                <span>
                  <strong>Efectivo</strong>
                </span>
              </label>
              <FieldError id="f-payment-error" message={errors.paymentMethod} />
            </fieldset>

            {isMulti && (source.type === 'kits' || source.type === 'mixed') && (
              <section className="cart-boxes" aria-label="Dedicatorias por caja">
                <h2 className="cart-boxes-title">Dedicatoria por caja</h2>
                <p className="hint">Escribí un mensaje para cada caja, si es un regalo.</p>
                {source.boxes.map((box, index) => {
                  const summaryBox = model.boxes?.[index];
                  const boxDedication = box.dedication ?? '';
                  return (
                    <div className="field cart-box" key={`${box.kitId}-${index}`}>
                      <label htmlFor={`f-box-dedication-${index}`}>
                        Caja {index + 1}: {summaryBox?.title ?? box.kitId} <span className="req">(opcional)</span>
                      </label>
                      <input
                        id={`f-box-dedication-${index}`}
                        name={`dedication-${index}`}
                        type="text"
                        value={boxDedication}
                        maxLength={DEDICATION_MAX}
                        placeholder="Escribí el mensaje para esta caja"
                        onChange={(e) => updateBoxDedication(index, e.target.value)}
                      />
                    </div>
                  );
                })}
              </section>
            )}

            {isMixed && (
              <section className="field cart-box" aria-label="Kit personalizado">
                <h2 className="cart-boxes-title">Tu caja personalizada</h2>
                <div className="field">
                  <label htmlFor="f-custom-dedication">Dedicatoria de esta caja (opcional)</label>
                  <input
                    id="f-custom-dedication"
                    type="text"
                    value={customDedication}
                    maxLength={DEDICATION_MAX}
                    placeholder="Escribí el mensaje para esta caja"
                    onChange={(event) => updateCustomDedication(event.target.value)}
                  />
                </div>
              </section>
            )}

            {!isMulti && (
            <div className="field">
              <label htmlFor="f-dedication">Dedicatoria (opcional)</label>
              <p id="f-dedication-hint" className="hint">
                Si es un regalo, escribí el mensaje que querés que lleve.
              </p>
              <textarea
                id="f-dedication"
                name="dedication"
                rows={3}
                value={values.dedication}
                onChange={(e) => update('dedication', e.target.value)}
                aria-invalid={errors.dedication ? true : undefined}
                aria-describedby={describedBy('f-dedication-hint', 'f-dedication-count', errors.dedication && 'f-dedication-error')}
              />
              <p
                id="f-dedication-count"
                className="counter num"
                data-over={dedicationLength > DEDICATION_MAX ? 'true' : undefined}
              >
                {dedicationLength} de {DEDICATION_MAX} caracteres
              </p>
              <FieldError id="f-dedication-error" message={errors.dedication} />
            </div>
            )}

            {/* Honeypot: real people never see or reach this field. Demo-level only. */}
            <div className="hp" aria-hidden="true">
              <label htmlFor="f-website">No completar este campo</label>
              <input id="f-website" ref={honeypotRef} type="text" name="website" tabIndex={-1} autoComplete="off" />
            </div>

            <div className="submit-block">
              <button type="submit" className="btn btn-primary submit-btn" disabled={submitting || !requiredComplete}>
                <ChatIcon />
                <span>{submitting ? 'Guardando tu pedido…' : 'Enviar pedido por WhatsApp'}</span>
              </button>
              {!requiredComplete && !submitting && (
                <p className="submit-note">Completá los campos obligatorios (nombre, entrega y pago) para enviar el pedido.</p>
              )}
              <p className="submit-note">
                Guardamos tu pedido y se abre WhatsApp con el mensaje listo para mandar. Queda pendiente hasta que lo
                confirmemos: hasta entonces no reservamos los productos.
              </p>
              <p className="submit-note">
                Podés leer nuestros <a href="/terminos">términos y condiciones</a>.
              </p>
              <p className="submit-note">
                Guardamos tu nombre, entrega y forma de pago en este dispositivo para la próxima vez.{' '}
                {hasProfile && (
                  <button type="button" className="link-button" onClick={forgetMe}>
                    Borrar mis datos
                  </button>
                )}
              </p>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function pick(errors: FormErrors, fields: FormField[]): FormErrors {
  const out: FormErrors = {};
  for (const field of fields) if (errors[field]) out[field] = errors[field];
  return out;
}

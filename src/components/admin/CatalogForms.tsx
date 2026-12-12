import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import type { UploadKind } from './photo';
import type { ActionResult } from '../../data/adminActions';
import { KIT_SIZES, formatARS, kitAvailability, parseWhole, productPrice } from '../../domain';
import type { CatalogErrors, KitFormValues, KitItemFormValues, Product, ProductFormValues, VariantFormValues } from '../../domain';
import { PlusIcon } from '../builder/icons';
import { imageUrlForKey, uploadImage } from './photo';

const fieldId = (key: string) => `f-${key.replace(/\./g, '-')}`;
const keyOfId = (id: string) => id.replace(/^f-/, '').replace(/-/g, '.');

/** Editing a field clears its own error so stale messages do not linger. */
function clearOnEdit(setErrors: (fn: (e: CatalogErrors) => CatalogErrors) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    const key = keyOfId((event.target as HTMLElement).id);
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _removed, ...rest } = e;
      return rest;
    });
  };
}

function fieldProps(errors: CatalogErrors, key: string) {
  return {
    id: fieldId(key),
    'aria-invalid': errors[key] ? (true as const) : undefined,
    'aria-describedby': errors[key] ? `${fieldId(key)}-error` : undefined,
  };
}

function FieldError({ errors, k }: { errors: CatalogErrors; k: string }) {
  return errors[k] ? (
    <p id={`${fieldId(k)}-error`} className="ad-error">
      {errors[k]}
    </p>
  ) : null;
}

/** Summary of every problem, focusable so keyboard and screen reader users land on it. */
function ErrorSummary({ errors, summaryRef }: { errors: CatalogErrors; summaryRef: React.RefObject<HTMLDivElement | null> }) {
  const keys = Object.keys(errors);
  if (keys.length === 0) return null;
  return (
    <div className="ad-alert" role="alert" tabIndex={-1} ref={summaryRef}>
      Hay {keys.length} {keys.length === 1 ? 'campo para corregir' : 'campos para corregir'}:
      <ul>
        {keys.map((k) => (
          <li key={k}>
            <a
              href={`#${fieldId(k)}`}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(fieldId(k))?.focus();
              }}
            >
              {errors[k]}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface ImageFieldProps {
  id: string;
  label: string;
  kind: UploadKind;
  value: string;
  onChange: (url: string) => void;
  error?: string;
  alt: string;
}

/** Optional JPEG/WebP image: optimized in the browser, uploaded to R2, previewed from `/api/images/<key>`. */
function ImageField({ id, label, kind, value, onChange, error, alt }: ImageFieldProps) {
  const [percent, setPercent] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [fileName, setFileName] = useState('');
  const shown = value.startsWith('data:') ? '' : value;

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setMessage('');
    setPercent(0);
    try {
      const uploaded = await uploadImage(file, kind, setPercent);
      onChange(imageUrlForKey(uploaded.key));
      setMessage('Foto subida. Se guarda cuando guardás los cambios.');
    } catch (uploadError) {
      setMessage(uploadError instanceof Error ? uploadError.message : 'No pudimos subir la foto.');
    } finally {
      setPercent(null);
    }
    input.value = '';
  };

  return (
    <div className="photo-field">
      <div className="ad-field">
        <label htmlFor={id}>{label}</label>
        <div className="ad-file">
          <input
            className="ad-file-input"
            id={id}
            type="file"
            accept="image/jpeg,image/webp"
            onChange={onFile}
            disabled={percent !== null}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-note`}
          />
          <label className="ad-btn ad-file-btn" htmlFor={id}>
            {percent !== null ? 'Subiendo…' : 'Elegir foto'}
          </label>
          <span className="ad-file-name">{fileName || (shown ? 'Foto actual cargada' : 'Sin archivo elegido')}</span>
        </div>
        <p id={`${id}-note`} className="ad-hint">
          Opcional. JPG o WebP; la reducimos y la pasamos a WebP de hasta 1 MB antes de subirla.
        </p>
        {percent !== null && (
          <progress max={100} value={percent} aria-label="Subiendo foto">
            {percent}%
          </progress>
        )}
        <p role="status" aria-live="polite" className="ad-hint">
          {percent !== null ? `Subiendo foto… ${percent}%` : message}
        </p>
        {error && <p className="ad-error">{error}</p>}
      </div>
      {shown && !error && <img className="photo-preview" src={shown} alt={alt} />}
      {shown && (
        <button
          type="button"
          className="ad-btn"
          onClick={() => {
            onChange('');
            setFileName('');
          }}
        >
          Quitar foto
        </button>
      )}
    </div>
  );
}

interface ProductFormProps {
  initial: ProductFormValues;
  existing?: Product;
  onSave: (values: ProductFormValues) => Promise<ActionResult>;
  onCancel: () => void;
}

export function ProductForm({ initial, existing, onSave, onCancel }: ProductFormProps) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<CatalogErrors>({});
  const [busy, setBusy] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    if (Object.keys(errors).length > 0) summaryRef.current?.focus();
  }, [errors]);

  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const guardedCancel = () => {
    if (dirty && !window.confirm('Tenés cambios sin guardar. ¿Salir sin guardar?')) return;
    onCancel();
  };
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const set = <K extends keyof ProductFormValues>(key: K, value: ProductFormValues[K]) => setValues((v) => ({ ...v, [key]: value }));
  const setVariant = (index: number, patch: Partial<VariantFormValues>) =>
    setValues((v) => ({ ...v, variants: v.variants.map((x, i) => (i === index ? { ...x, ...patch } : x)) }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await onSave(values);
    setBusy(false);
    if (!result.ok && result.errors) setErrors(result.errors);
    else if (!result.ok) setErrors({ form: result.message });
  };

  return (
    <form className="ad-card cat-form" onSubmit={submit} onChange={clearOnEdit(setErrors)} noValidate aria-labelledby="product-form-title">
      <button type="button" className="ad-btn ad-back-btn" onClick={guardedCancel}>
        ← Volver al catálogo
      </button>
      <h2 id="product-form-title" tabIndex={-1} ref={titleRef}>
        {existing ? `Editar ${existing.name}` : 'Nuevo producto'}
      </h2>
      <ErrorSummary errors={errors} summaryRef={summaryRef} />

      <section className="form-section">
        <h3>Información general</h3>
      <div className="ad-field">
        <label htmlFor="f-name">Nombre</label>
        <input className="ad-input" {...fieldProps(errors, 'name')} value={values.name} autoComplete="off" onChange={(e) => set('name', e.target.value)} />
        <FieldError errors={errors} k="name" />
      </div>
      <div className="ad-form-row" data-cols="2">
        <div className="ad-field">
          <label htmlFor="f-price">Precio ($)</label>
          <input className="ad-input num" {...fieldProps(errors, 'price')} inputMode="numeric" value={values.price} autoComplete="off" onChange={(e) => set('price', e.target.value)} />
          <FieldError errors={errors} k="price" />
        </div>
        <div className="ad-field">
          <label htmlFor="f-description">Descripción (opcional)</label>
          <textarea className="ad-textarea" id="f-description" value={values.description} onChange={(e) => set('description', e.target.value)} />
        </div>
      </div>
      </section>

      <section className="form-section">
        <h3>Imagen</h3>
      <ImageField id="f-photo" label="Foto del producto" kind="products" value={values.photo} onChange={(url) => set('photo', url)} error={errors.photo} alt="Vista previa de la foto del producto" />
      </section>

      <section className="form-section" aria-describedby={errors.variants ? 'f-variants-error' : undefined}>
        <h3>Variantes</h3>
        {errors.variants && (
          <p id="f-variants-error" className="ad-error">
            {errors.variants}
          </p>
        )}
        {values.variants.map((variant, i) => (
          <fieldset key={variant.id ?? `new-${i}`}>
            <legend>Variante {i + 1}</legend>
            <div className="ad-form-row" data-cols="3">
              <div className="ad-field">
                <label htmlFor={fieldId(`variants.${i}.label`)}>Nombre (ej. Coco)</label>
                <input className="ad-input" {...fieldProps(errors, `variants.${i}.label`)} value={variant.label} autoComplete="off" onChange={(e) => setVariant(i, { label: e.target.value })} />
                <FieldError errors={errors} k={`variants.${i}.label`} />
              </div>
              {variant.id ? (
                <div className="ad-field">
                  <span className="ad-legend">Stock</span>
                  <p>{variant.stock} físicas</p>
                  <p className="ad-hint">Se ajusta desde la pantalla Stock, así queda en el historial.</p>
                </div>
              ) : (
                <div className="ad-field">
                  <label htmlFor={fieldId(`variants.${i}.stock`)}>Stock inicial</label>
                  <input className="ad-input num" {...fieldProps(errors, `variants.${i}.stock`)} inputMode="numeric" value={variant.stock} autoComplete="off" onChange={(e) => setVariant(i, { stock: e.target.value })} />
                  <FieldError errors={errors} k={`variants.${i}.stock`} />
                </div>
              )}
            </div>
            <ImageField
              id={fieldId(`variants.${i}.photo`)}
              label={`Foto de la variante ${i + 1}`}
              kind="products"
              value={variant.photo}
              onChange={(url) => setVariant(i, { photo: url })}
              error={errors[`variants.${i}.photo`]}
              alt={`Vista previa de la variante ${variant.label || i + 1}`}
            />
            {!variant.id && values.variants.length > 1 && (
              <div>
                <button type="button" className="ad-btn" onClick={() => setValues((v) => ({ ...v, variants: v.variants.filter((_, n) => n !== i) }))}>
                  Quitar variante {i + 1}
                </button>
              </div>
            )}
          </fieldset>
        ))}
        <div>
          <button type="button" className="ad-btn" onClick={() => setValues((v) => ({ ...v, variants: [...v.variants, { label: '', stock: '0', photo: '' }] }))}>
            <PlusIcon /> Agregar variante
          </button>
        </div>
      </section>

      <section className="form-section">
        <h3>Visibilidad</h3>
        <label className="ad-check">
          <input type="checkbox" checked={values.active} onChange={(e) => set('active', e.target.checked)} />
          Activo (visible en el sitio)
        </label>
      </section>

      <div className="cat-actions">
        <button type="submit" className="ad-btn" data-kind="primary" disabled={busy} aria-busy={busy || undefined}>
          {existing ? 'Guardar cambios' : 'Crear producto'}
        </button>
        <button type="button" className="ad-btn" onClick={guardedCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

interface KitFormProps {
  initial: KitFormValues;
  existingName?: string;
  products: Product[];
  onSave: (values: KitFormValues) => Promise<ActionResult>;
  onCancel: () => void;
}

export function KitForm({ initial, existingName, products, onSave, onCancel }: KitFormProps) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<CatalogErrors>({});
  const [busy, setBusy] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    if (Object.keys(errors).length > 0) summaryRef.current?.focus();
  }, [errors]);

  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const guardedCancel = () => {
    if (dirty && !window.confirm('Tenés cambios sin guardar. ¿Salir sin guardar?')) return;
    onCancel();
  };
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const set = <K extends keyof KitFormValues>(key: K, value: KitFormValues[K]) => setValues((v) => ({ ...v, [key]: value }));
  const setItem = (index: number, patch: Partial<KitItemFormValues>) =>
    setValues((v) => ({ ...v, items: v.items.map((x, i) => (i === index ? { ...x, ...patch } : x)) }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await onSave(values);
    setBusy(false);
    if (!result.ok && result.errors) setErrors(result.errors);
    else if (!result.ok) setErrors({ form: result.message });
  };

  // Live availability with today's stock, from whatever valid lines are typed so far.
  const previewItems = values.items
    .filter((i) => products.some((p) => p.id === i.productId) && parseWhole(i.quantity) >= 1)
    .map((i) => ({ kitId: 'preview', productId: i.productId, quantity: parseWhole(i.quantity) }));
  const preview = kitAvailability({ id: 'preview', name: '', size: '', price: 0, active: true }, previewItems, products);
  const suggested = previewItems.reduce((sum, i) => {
    const product = products.find((p) => p.id === i.productId);
    return product && product.variants.length > 0 ? sum + productPrice(product) * i.quantity : sum;
  }, 0);
  const nameOf = (id: string) => products.find((p) => p.id === id)?.name ?? id;

  return (
    <form className="ad-card cat-form" onSubmit={submit} onChange={clearOnEdit(setErrors)} noValidate aria-labelledby="kit-form-title">
      <button type="button" className="ad-btn ad-back-btn" onClick={guardedCancel}>
        ← Volver al catálogo
      </button>
      <h2 id="kit-form-title" tabIndex={-1} ref={titleRef}>
        {existingName ? `Editar kit ${existingName}` : 'Nuevo kit'}
      </h2>
      <ErrorSummary errors={errors} summaryRef={summaryRef} />

      <section className="form-section">
        <h3>Información general</h3>
      <div className="ad-form-row" data-cols="2">
        <div className="ad-field">
          <label htmlFor="f-name">Nombre</label>
          <input className="ad-input" {...fieldProps(errors, 'name')} value={values.name} autoComplete="off" onChange={(e) => set('name', e.target.value)} />
          <FieldError errors={errors} k="name" />
        </div>
        <div className="ad-field">
          <label htmlFor="f-size">Tamaño</label>
          <select className="ad-select" {...fieldProps(errors, 'size')} value={values.size} onChange={(e) => set('size', e.target.value)}>
            {KIT_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <FieldError errors={errors} k="size" />
        </div>
      </div>
      <div className="ad-form-row" data-cols="2">
        <div className="ad-field">
          <label htmlFor="f-price">Precio del kit ($)</label>
          <input className="ad-input num" {...fieldProps(errors, 'price')} inputMode="numeric" value={values.price} autoComplete="off" onChange={(e) => set('price', e.target.value)} />
          <FieldError errors={errors} k="price" />
          {suggested > 0 && <p className="ad-hint">Los productos del contenido suman {formatARS(suggested)} a precio de hoy.</p>}
        </div>
        <div className="ad-field">
          <label htmlFor="f-season">Temporada (opcional)</label>
          <input className="ad-input" id="f-season" value={values.season} autoComplete="off" onChange={(e) => set('season', e.target.value)} />
        </div>
      </div>
      <div className="ad-field">
        <label htmlFor="f-description">Descripción (opcional)</label>
        <textarea className="ad-textarea" id="f-description" value={values.description} onChange={(e) => set('description', e.target.value)} />
      </div>
      </section>

      <section className="form-section">
        <h3>Imagen</h3>
      <ImageField id="f-photo" label="Foto del kit" kind="kits" value={values.photo ?? ''} onChange={(url) => set('photo', url)} error={errors.photo} alt="Vista previa de la foto del kit" />
      </section>

      <section className="form-section" aria-describedby={errors.items ? 'f-items-error' : undefined}>
        <h3>Contenido del kit</h3>
        {errors.items && (
          <p id="f-items-error" className="ad-error">
            {errors.items}
          </p>
        )}
        {values.items.map((item, i) => (
          <div className="ad-form-row" data-cols="3" key={i}>
            <div className="ad-field">
              <label htmlFor={fieldId(`items.${i}.productId`)}>Producto {i + 1}</label>
              <select className="ad-select" {...fieldProps(errors, `items.${i}.productId`)} value={item.productId} onChange={(e) => setItem(i, { productId: e.target.value })}>
                <option value="">Elegí un producto</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.active ? '' : ' (inactivo)'}
                  </option>
                ))}
              </select>
              <FieldError errors={errors} k={`items.${i}.productId`} />
            </div>
            <div className="ad-field">
              <label htmlFor={fieldId(`items.${i}.quantity`)}>Cantidad</label>
              <input className="ad-input num" {...fieldProps(errors, `items.${i}.quantity`)} inputMode="numeric" value={item.quantity} autoComplete="off" onChange={(e) => setItem(i, { quantity: e.target.value })} />
              <FieldError errors={errors} k={`items.${i}.quantity`} />
            </div>
            <div className="ad-field">
              <span className="ad-legend" aria-hidden="true">&nbsp;</span>
              <button type="button" className="ad-btn" onClick={() => setValues((v) => ({ ...v, items: v.items.filter((_, n) => n !== i) }))}>
                Quitar producto {i + 1}
              </button>
            </div>
          </div>
        ))}
        <div>
          <button type="button" className="ad-btn" onClick={() => setValues((v) => ({ ...v, items: [...v.items, { productId: '', quantity: '1' }] }))}>
            <PlusIcon /> Agregar producto
          </button>
        </div>
      <div className="cat-preview" role="status" aria-live="polite">
        <strong>Disponibilidad hoy: </strong>
        {previewItems.length === 0
          ? 'Agregá productos para verla.'
          : preview.available
            ? 'Disponible, hay stock para todo el contenido.'
            : `Sin stock. ${preview.shortages.map((s) => `${nameOf(s.productId)}: hacen falta ${s.required} y hay ${s.available}`).join('; ')}.`}
      </div>
      </section>

      <section className="form-section">
        <h3>Visibilidad</h3>
        <label className="ad-check">
          <input type="checkbox" checked={values.active} onChange={(e) => set('active', e.target.checked)} />
          Activo (visible en el sitio)
        </label>
      </section>

      <div className="cat-actions">
        <button type="submit" className="ad-btn" data-kind="primary" disabled={busy} aria-busy={busy || undefined}>
          {existingName ? 'Guardar cambios' : 'Crear kit'}
        </button>
        <button type="button" className="ad-btn" onClick={guardedCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

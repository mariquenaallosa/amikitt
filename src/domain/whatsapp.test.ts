import { describe, expect, it } from 'vitest';
import { buildWhatsAppMessage, whatsappUrl } from './whatsapp';
import type { Order } from './types';

const kitOrder: Order = {
  id: 'o1',
  code: 'AK-7QX2',
  status: 'Pending',
  kind: 'kit',
  kitTemplateId: 'mini-1',
  kitName: 'Mini 1',
  kitPrice: 15000,
  customerName: 'Sofi',
  fulfillment: 'delivery',
  address: 'Bolívar 1234, Posadas',
  dedication: 'Feliz cumple!',
  paymentMethod: 'transfer',
  items: [
    { productId: 'cream', productName: 'Crema para manos', quantity: 1, unitPrice: 0 },
    { productId: 'mouthwash', productName: 'Enjuague bucal', quantity: 2, unitPrice: 0 },
  ],
  total: 15000,
  createdAt: '2026-11-30T12:00:00.000Z',
  expiresAt: '2026-12-01T12:00:00.000Z',
};

describe('buildWhatsAppMessage', () => {
  it('includes the order code, kit, items, total and customer data in Spanish', () => {
    const msg = buildWhatsAppMessage(kitOrder);
    expect(msg).toContain('AK-7QX2');
    expect(msg).toContain('Mini 1');
    expect(msg).toContain('1 x Crema para manos');
    expect(msg).toContain('2 x Enjuague bucal');
    expect(msg).toContain('$15.000');
    expect(msg).toContain('Sofi');
    expect(msg).toContain('Bolívar 1234, Posadas');
    expect(msg).toContain('Feliz cumple!');
    expect(msg).toContain('Transferencia');
  });

  it('says shipping is agreed over WhatsApp and never promises installments', () => {
    const msg = buildWhatsAppMessage(kitOrder).toLowerCase();
    expect(msg).toContain('envío a coordinar');
    expect(msg).not.toContain('cuota');
  });

  it('lists every multi-kit box with its own dedication before aggregated items', () => {
    const multi: Order = {
      ...kitOrder,
      kitTemplateId: undefined,
      kitName: undefined,
      kitPrice: undefined,
      dedication: undefined,
      total: 38000,
      kitBoxes: [
        { kitTemplateId: 'mini-1', kitName: 'Mini 1', kitPrice: 15000, dedication: 'Para vos', sortOrder: 0 },
        { kitTemplateId: 'mini-1', kitName: 'Mini 1', kitPrice: 15000, dedication: 'Gracias', sortOrder: 1 },
        { kitTemplateId: 'medio-1', kitName: 'Medio 1', kitPrice: 8000, sortOrder: 2 },
      ],
      items: [
        { productId: 'cream', productName: 'Crema para manos', quantity: 3, unitPrice: 0 },
        { productId: 'mouthwash', productName: 'Enjuague bucal', quantity: 4, unitPrice: 0 },
      ],
    };
    const msg = buildWhatsAppMessage(multi);
    expect(msg).toContain('Kits:');
    expect(msg).toContain('- Mini 1 — Para vos ($15.000)');
    expect(msg).toContain('- Mini 1 — Gracias ($15.000)');
    expect(msg).toContain('- Medio 1 ($8.000)');
    expect(msg).toContain('- 3 x Crema para manos');
    expect(msg).toContain('- 4 x Enjuague bucal');
    expect(msg).toContain('$38.000');
    expect(msg).not.toContain('Dedicatoria:');
  });

  it('lists predefined boxes and the personalized box in a mixed order', () => {
    const mixed: Order = {
      ...kitOrder,
      kitTemplateId: undefined,
      kitName: undefined,
      kitPrice: undefined,
      dedication: 'Para la custom',
      total: 18000,
      customTotal: 3000,
      kitBoxes: [{ kitTemplateId: 'mini-1', kitName: 'Mini 1', kitPrice: 15000, dedication: 'Para vos', sortOrder: 0 }],
    };
    const msg = buildWhatsAppMessage(mixed);
    expect(msg).toContain('- Mini 1 — Para vos ($15.000)');
    expect(msg).toContain('- Kit personalizado — Para la custom ($3.000)');
    expect(msg).toContain('$18.000');
    expect(msg).not.toContain('Dedicatoria: Para la custom');
  });

  it('labels a custom kit and its per-line prices', () => {
    const custom: Order = {
      ...kitOrder,
      kind: 'custom',
      kitName: undefined,
      kitPrice: undefined,
      fulfillment: 'pickup',
      address: undefined,
      dedication: undefined,
      paymentMethod: 'cash',
      total: 7000,
    };
    const msg = buildWhatsAppMessage(custom);
    expect(msg).toContain('Kit armado por mí');
    expect(msg).toContain('Retiro en Posadas');
    expect(msg).toContain('Efectivo');
    expect(msg).not.toContain('Dedicatoria');
  });
});

describe('whatsappUrl', () => {
  it('builds a wa.me link with digits only and an encoded message', () => {
    const url = whatsappUrl('+54 9 376 400-0000', 'Hola AmiKit & amigos');
    expect(url).toBe('https://wa.me/5493764000000?text=Hola%20AmiKit%20%26%20amigos');
  });

  it('encodes line breaks and accents', () => {
    const url = whatsappUrl('5493764000000', 'línea 1\nlínea 2');
    expect(url).toContain('l%C3%ADnea%201%0Al%C3%ADnea%202');
  });
});

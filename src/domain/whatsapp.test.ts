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

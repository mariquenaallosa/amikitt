/**
 * WhatsApp destination phone for orders. Can be set via PUBLIC_WHATSAPP_PHONE env variable.
 * Country code + area code + number, digits only, no "+".
 */
export const WHATSAPP_PHONE =
  (typeof import.meta !== 'undefined' && import.meta.env?.PUBLIC_WHATSAPP_PHONE) || '5493764000000';

/** A variant with this many available units or fewer is highlighted as low stock. */
export const LOW_STOCK_THRESHOLD = 3;

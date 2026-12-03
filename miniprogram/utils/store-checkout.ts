export interface StoreQuote {
  productId: string;
  productName: string;
  quantity: number;
  unitPriceCents: number;
  shippingFeeCents: number;
  totalCents: number;
}

export interface StoreOrder extends StoreQuote {
  id: string;
  orderNumber: string;
  status: 'pending_payment' | 'cancelled' | 'expired';
  createdAt: string;
  expiresAt: string;
}

export interface StoreOrderPage { items: StoreOrder[]; total: number; limit: number; offset: number }

export function storeMoney(cents: number) {
  return '¥' + (cents / 100).toFixed(2);
}

function validCents(value: number, minimum: number) {
  return Number.isSafeInteger(value) && value >= minimum && value <= 1000000000;
}

export function isStoreQuote(value: unknown): value is StoreQuote {
  if (!value || typeof value !== 'object') return false;
  const quote = value as StoreQuote;
  return typeof quote.productId === 'string' && /^[a-z0-9][a-z0-9-]{1,31}$/.test(quote.productId)
    && typeof quote.productName === 'string' && quote.productName.length > 0 && quote.productName.length <= 80
    && Number.isInteger(quote.quantity) && quote.quantity >= 1 && quote.quantity <= 99
    && validCents(quote.unitPriceCents, 1) && validCents(quote.shippingFeeCents, 0)
    && validCents(quote.totalCents, 1) && quote.totalCents === quote.unitPriceCents * quote.quantity + quote.shippingFeeCents;
}

export function isStoreOrder(value: unknown): value is StoreOrder {
  if (!isStoreQuote(value)) return false;
  const order = value as StoreOrder;
  return typeof order.id === 'string' && /^[0-9a-f-]{36}$/i.test(order.id)
    && typeof order.orderNumber === 'string' && /^MS[A-F0-9]{26}$/.test(order.orderNumber)
    && ['pending_payment', 'cancelled', 'expired'].includes(order.status)
    && typeof order.createdAt === 'string' && Number.isFinite(Date.parse(order.createdAt))
    && typeof order.expiresAt === 'string' && Number.isFinite(Date.parse(order.expiresAt));
}

export function isStoreOrderPage(value: unknown): value is StoreOrderPage {
  if (!value || typeof value !== 'object') return false;
  const page = value as StoreOrderPage;
  return Number.isSafeInteger(page.limit) && page.limit >= 1 && page.limit <= 50
    && Number.isSafeInteger(page.offset) && page.offset >= 0 && Number.isSafeInteger(page.total) && page.total >= 0
    && Array.isArray(page.items) && page.items.length <= page.limit && page.items.every(isStoreOrder);
}

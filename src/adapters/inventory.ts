import { Adapter } from './base';

export interface Sku {
  sku: string;
  deviceId: string;
  colorId: string;
  storageGb: number;
  priceCents: number;
  stock: number;
}
export interface TradeInQuote {
  quoteId: string;
  modelId: string;
  condition: string;
  creditCents: number;
  expiresAt: string;
}
export interface Shipment {
  shipmentId: string;
  kind: 'SIM' | 'DEVICE' | 'PICKUP';
  status: string;
  carrier: string | null;
  trackingNumber: string | null;
  events: { status: string; at: string }[];
}
export interface ImeiCheck {
  imei: string;
  model: string;
  compatible: boolean;
  esim: boolean;
  reason: string | null;
}

export class InventoryAdapter extends Adapter {
  async getSkus(deviceIds: readonly string[]): Promise<Sku[]> {
    const res = await this.send<{ items: Sku[] }>({ method: 'POST', path: '/v1/skus:batchGet', body: { deviceIds } }, { safe: true });
    return this.unwrap(res).items;
  }

  async getSku(sku: string): Promise<Sku> {
    return this.unwrap(await this.send<Sku>({ method: 'GET', path: `/v1/skus/${encodeURIComponent(sku)}` }));
  }

  async quoteTradeIn(modelId: string, condition: string): Promise<TradeInQuote> {
    const res = await this.send<TradeInQuote>({ method: 'POST', path: '/v1/trade-in/quotes', body: { modelId, condition } }, { safe: true });
    return this.unwrap(res, { model_not_accepted: 'NOT_ELIGIBLE', invalid_condition: 'INVALID_INPUT' });
  }

  async getTradeInQuote(quoteId: string): Promise<TradeInQuote> {
    const res = await this.send<TradeInQuote>({ method: 'GET', path: `/v1/trade-in/quotes/${encodeURIComponent(quoteId)}` });
    return this.unwrap(res, { quote_expired: 'TRADE_IN_EXPIRED', quote_not_found: 'NOT_FOUND' });
  }

  async reserve(sku: string, idempotencyKey: string): Promise<{ reservationId: string }> {
    const res = await this.send<{ reservationId: string }>({ method: 'POST', path: '/v1/reservations', body: { sku } }, { idempotencyKey });
    return this.unwrap(res, { out_of_stock: 'OUT_OF_STOCK' });
  }

  async release(sku: string): Promise<void> {
    await this.send({ method: 'POST', path: '/v1/reservations/release', body: { sku } }, { safe: true });
  }

  async createShipment(kind: Shipment['kind'], idempotencyKey: string): Promise<Shipment> {
    return this.unwrap(await this.send<Shipment>({ method: 'POST', path: '/v1/shipments', body: { kind } }, { idempotencyKey }));
  }

  async getShipment(id: string): Promise<Shipment> {
    return this.unwrap(await this.send<Shipment>({ method: 'GET', path: `/v1/shipments/${encodeURIComponent(id)}` }));
  }

  async checkImei(imei: string): Promise<ImeiCheck> {
    return this.unwrap(await this.send<ImeiCheck>({ method: 'GET', path: `/v1/imei/${encodeURIComponent(imei)}` }));
  }
}

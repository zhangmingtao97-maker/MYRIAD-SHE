import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { AuditService } from '../admin/audit.service';
import { accountDeletedException } from '../auth/auth-errors';
import { DatabaseService } from '../database/database.service';
import { parseDatabaseCount } from '../pagination';
import { DataEncryptionService } from '../security/data-encryption.service';
import { normalizeShippingAddress } from '../user/shipping-address';
import { isStoreCheckoutEnabled, isStoreDisplayOpen, storeShippingFee } from './store-access';
import { CreateStoreOrderDto, SaveStoreInventoryDto, StoreQuoteDto, storeOrderHoldMinutes, storeProductIdPattern } from './store-checkout.dto';

type PublishedProduct = { id: string; name: string; image: string; enabled: boolean };
type Inventory = { productId: string; unitPriceCents: number; stockOnHand: number; enabled: boolean; version: number };
type OrderStatus = 'pending_payment' | 'cancelled' | 'expired';
type OrderRow = {
  id: string; orderNumber: string; productId: string; productName: string; quantity: number;
  unitPriceCents: number; shippingFeeCents: number; totalCents: number;
  status: OrderStatus; expiresAt: Date; createdAt: Date;
};
type RetryOrderRow = OrderRow & { addressId: string; addressVersion: number };
const inventoryColumns = `product_id as "productId", unit_price_cents as "unitPriceCents",
  stock_on_hand as "stockOnHand", enabled, version`;
const pendingReservations = `status = 'pending_payment' and expires_at > statement_timestamp()`;
const displayStatus = `case when status = 'pending_payment' and expires_at <= statement_timestamp()
  then 'expired' else status end`;
const orderColumns = `id, order_number as "orderNumber", product_id as "productId", product_name as "productName",
  quantity, unit_price_cents as "unitPriceCents", shipping_fee_cents as "shippingFeeCents",
  total_cents as "totalCents", ${displayStatus} as status, expires_at as "expiresAt", created_at as "createdAt"`;

function readPublishedProducts(value: unknown): PublishedProduct[] {
  if (!Array.isArray(value)) return [];
  return value.filter((product): product is PublishedProduct => product && typeof product === 'object'
    && typeof product.id === 'string' && typeof product.name === 'string' && typeof product.image === 'string');
}

@Injectable()
export class StoreCheckoutService {
  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly encryption: DataEncryptionService,
    private readonly audit: AuditService,
  ) {}

  private async requireCheckout(client: PoolClient) {
    if (!isStoreCheckoutEnabled(this.config) || !await isStoreDisplayOpen(client)) {
      throw new ForbiddenException('商城购买暂未开放');
    }
  }

  private async publishedProducts(client: PoolClient, lock = false) {
    const result = await client.query<{ products: unknown }>(
      `select content->'products' as products from content_daily_objects where id = 1 ${lock ? 'for share' : ''}`,
    );
    return readPublishedProducts(result.rows[0]?.products);
  }

  private async reserved(client: PoolClient, productId: string) {
    const result = await client.query<{ total: string }>(
      `select coalesce(sum(quantity), 0)::text as total from store_orders
         where product_id = $1 and ${pendingReservations}`, [productId],
    );
    return parseDatabaseCount(result.rows[0]?.total, '预占库存');
  }

  private async quoteOrder(client: PoolClient, input: StoreQuoteDto, lock = false) {
    const products = await this.publishedProducts(client, lock);
    const product = products.find(item => item.id === input.productId && item.enabled === true);
    if (!product) throw new NotFoundException('商品已下架或不存在');
    const { rows } = await client.query<Inventory>(
      `select ${inventoryColumns} from store_inventory where product_id = $1 ${lock ? 'for update' : ''}`, [product.id],
    );
    const inventory = rows[0];
    if (!inventory?.enabled) throw new ConflictException('商品暂不可购买');
    const available = inventory.stockOnHand - await this.reserved(client, product.id);
    if (input.quantity > available) throw new ConflictException('可售库存不足，请减小购买数量');
    const shippingFeeCents = storeShippingFee(this.config);
    return {
      product, unitPriceCents: inventory.unitPriceCents, shippingFeeCents,
      totalCents: input.quantity * inventory.unitPriceCents + shippingFeeCents,
    };
  }

  async quote(input: StoreQuoteDto) {
    return this.database.withTransaction(async client => {
      await this.requireCheckout(client);
      const { product, ...amounts } = await this.quoteOrder(client, input);
      return { ...amounts, productId: product.id, productName: product.name, quantity: input.quantity };
    });
  }

  async create(userId: string, input: CreateStoreOrderDto) {
    return this.database.withTransaction(async client => {
      // The user lock serializes retries and address changes for this buyer.
      const user = await client.query<{ addressVersion: number }>(
        `select shipping_address_revision as "addressVersion" from users where id = $1 and status = 'active' for update`, [userId],
      );
      if (!user.rows[0]) throw accountDeletedException();
      const existing = await client.query<RetryOrderRow>(
        `select ${orderColumns}, address_id as "addressId", address_version as "addressVersion"
          from store_orders where user_id = $1 and request_key = $2`, [userId, input.requestKey],
      );
      const previous = existing.rows[0];
      if (previous) {
        const { addressId, addressVersion, ...order } = previous;
        if (order.productId !== input.productId || order.quantity !== input.quantity || order.totalCents !== input.expectedTotalCents
          || addressId !== input.addressId || addressVersion !== input.addressVersion) {
          throw new ConflictException('提交内容已变化，请重新确认订单');
        }
        return order;
      }
      await this.requireCheckout(client);
      if (user.rows[0].addressVersion !== input.addressVersion) throw new ConflictException('收货地址已更新，请重新选择');
      const address = await client.query<{ addressEncrypted: unknown }>(
        'select address_encrypted as "addressEncrypted" from user_shipping_addresses where user_id = $1 and id = $2',
        [userId, input.addressId],
      );
      if (!address.rows[0]) throw new BadRequestException('请选择自己的有效收货地址');
      const snapshot = normalizeShippingAddress(this.encryption.decryptJson(address.rows[0].addressEncrypted, 'user.address'));
      const { product, unitPriceCents, shippingFeeCents, totalCents } = await this.quoteOrder(client, input, true);
      if (totalCents !== input.expectedTotalCents) throw new ConflictException('金额已更新，请重新确认订单');
      const orderNumber = 'MS' + randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase();
      const inserted = await client.query<OrderRow>(
        `insert into store_orders (order_number, user_id, request_key, product_id, product_name, product_image, quantity,
           unit_price_cents, shipping_fee_cents, total_cents, address_id, address_version, address_encrypted, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb,
           statement_timestamp() + make_interval(mins => $14)) returning ${orderColumns}`,
        [orderNumber, userId, input.requestKey, product.id, product.name, product.image, input.quantity, unitPriceCents,
          shippingFeeCents, totalCents, input.addressId, input.addressVersion,
          JSON.stringify(this.encryption.encryptJson(snapshot, 'store.order.address')), storeOrderHoldMinutes],
      );
      return inserted.rows[0];
    });
  }

  async cancel(userId: string, id: string) {
    const result = await this.database.query<OrderRow>(
      `update store_orders set status = 'cancelled', updated_at = now()
       where id = $1 and user_id = $2 and ${pendingReservations} returning ${orderColumns}`, [id, userId],
    );
    if (result.rows[0]) return result.rows[0];
    const order = await this.database.query<OrderRow>(`select ${orderColumns} from store_orders where id = $1 and user_id = $2`, [id, userId]);
    if (!order.rows[0]) throw new NotFoundException('订单不存在');
    return order.rows[0];
  }

  async listOrders(limit: number, offset: number, filter: { userId: string } | { orderNumber: string; status: string }) {
    const forBuyer = 'userId' in filter;
    const where = forBuyer
      ? 'where user_id = $1'
      : `where ($1::text = '' or order_number = $1) and ($2::text = '' or (${displayStatus}) = $2)`;
    const values = forBuyer ? [filter.userId] : [filter.orderNumber, filter.status];
    return this.database.withTransaction(async client => {
      await client.query('set transaction isolation level repeatable read read only');
      const result = await client.query<OrderRow>(
        `select ${orderColumns} from store_orders ${where}
          order by created_at desc, id desc limit $${values.length + 1} offset $${values.length + 2}`, [...values, limit, offset],
      );
      const count = await client.query<{ total: string }>(`select count(*)::text as total from store_orders ${where}`, values);
      return { items: result.rows, total: parseDatabaseCount(count.rows[0]?.total), limit, offset };
    });
  }

  async inventory() {
    return this.database.withTransaction(async client => {
      await client.query('set transaction isolation level repeatable read read only');
      const products = await this.publishedProducts(client);
      const stock = await client.query<Inventory & { reserved: string }>(
        `select ${inventoryColumns}, coalesce((select sum(quantity) from store_orders
          where product_id = store_inventory.product_id and ${pendingReservations}), 0)::text as reserved from store_inventory`,
      );
      const byId = new Map(stock.rows.map(row => [row.productId, row]));
      return { checkoutEnabled: isStoreCheckoutEnabled(this.config) && await isStoreDisplayOpen(client), items: products.map(product => {
        const entry = byId.get(product.id);
        const reserved = entry ? parseDatabaseCount(entry.reserved, '预占库存') : 0;
        return {
          productId: product.id, name: product.name, published: product.enabled === true, reserved,
          unitPriceCents: entry?.unitPriceCents ?? null, stockOnHand: entry?.stockOnHand ?? 0,
          enabled: entry?.enabled ?? false, version: entry?.version ?? 0,
        };
      }) };
    });
  }

  async saveInventory(productId: string, input: SaveStoreInventoryDto, adminId: string) {
    if (!storeProductIdPattern.test(productId)) throw new BadRequestException('商品编号无效');
    return this.database.withTransaction(async client => {
      const product = (await this.publishedProducts(client, true)).find(item => item.id === productId);
      if (!product) throw new NotFoundException('请先发布商品资料');
      // Serialize stock changes with checkout. Reject any new stock below active holds.
      const existing = await client.query<Inventory>(
        `select ${inventoryColumns} from store_inventory where product_id = $1 for update`, [productId],
      );
      if ((existing.rows[0]?.version ?? 0) !== input.version) throw new ConflictException('库存已更新，请重新读取');
      const reserved = await this.reserved(client, productId);
      if (input.stockOnHand < reserved) throw new ConflictException('实物库存不能低于订单已预占数量');
      const values = [productId, input.unitPriceCents, input.stockOnHand, input.enabled, input.version];
      const result = input.version === 0
        ? await client.query<Inventory>(
            `insert into store_inventory (product_id, unit_price_cents, stock_on_hand, enabled)
             values ($1, $2, $3, $4) on conflict do nothing returning ${inventoryColumns}`, values.slice(0, 4),
          )
        : await client.query<Inventory>(
            `update store_inventory set unit_price_cents = $2, stock_on_hand = $3, enabled = $4,
              version = version + 1, updated_at = now() where product_id = $1 and version = $5 returning ${inventoryColumns}`, values,
          );
      if (!result.rows[0]) throw new ConflictException('库存已更新，请重新读取');
      await this.audit.record({ actorType: 'admin', actorId: adminId, action: 'store.inventory.updated',
        resourceType: 'store_product', resourceId: productId, metadata: {
          unitPriceCents: input.unitPriceCents, stockOnHand: input.stockOnHand, enabled: input.enabled,
        } }, client);
      return { ...result.rows[0], name: product.name, published: product.enabled === true, reserved };
    });
  }
}

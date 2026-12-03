import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service';
import { parseIntegerConfig } from '../config/environment';

type StoreReader = Pick<DatabaseService, 'query'>;

export async function isStoreDisplayOpen(database: StoreReader) {
  const result = await database.query<{ store: unknown; entryEnabled: unknown }>(
    `select (select value from system_settings where key = 'store_enabled') as store,
            (select enabled from content_practice_entries where coalesce(target, key) = 'daily-goods' order by sort_order limit 1) as "entryEnabled"`,
  );
  const row = result.rows[0];
  return row?.store === true && row?.entryEnabled === true;
}

// Checkout currently runs end-to-end through order creation in a test environment.
export function isStoreCheckoutEnabled(config: ConfigService) {
  const environment = String(config.get('APP_ENV', 'local')).toLowerCase();
  return !['production', 'prod'].includes(environment) && String(config.get('STORE_CHECKOUT_ENABLED')) === 'true';
}

export function storeShippingFee(config: ConfigService) {
  return parseIntegerConfig(config.get('STORE_SHIPPING_FEE_CENTS'), 'STORE_SHIPPING_FEE_CENTS', 0, 0, 100000);
}

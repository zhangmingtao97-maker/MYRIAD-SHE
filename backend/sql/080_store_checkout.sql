create table store_inventory (
  product_id text primary key check (product_id ~ '^[a-z0-9][a-z0-9-]{1,31}$'),
  unit_price_cents integer not null check (unit_price_cents between 1 and 10000000),
  stock_on_hand integer not null check (stock_on_hand between 0 and 1000000),
  enabled boolean not null default false,
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now()
);

create table store_orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  user_id uuid not null references users(id) on delete cascade,
  request_key text not null,
  product_id text not null references store_inventory(product_id),
  product_name text not null,
  product_image text not null,
  quantity integer not null check (quantity between 1 and 99),
  unit_price_cents integer not null check (unit_price_cents > 0),
  shipping_fee_cents integer not null check (shipping_fee_cents >= 0),
  total_cents integer not null check (total_cents = quantity * unit_price_cents + shipping_fee_cents),
  address_id uuid not null,
  address_version integer not null check (address_version >= 0),
  address_encrypted jsonb not null,
  status text not null default 'pending_payment' check (status in ('pending_payment', 'cancelled')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, request_key)
);

create index store_orders_user_date_idx on store_orders (user_id, created_at desc, id desc);
create index store_orders_date_idx on store_orders (created_at desc, id desc);
create index store_orders_reservations_idx on store_orders (product_id, expires_at) where status = 'pending_payment';

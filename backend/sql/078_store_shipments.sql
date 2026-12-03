create table store_shipments (
  id uuid primary key default gen_random_uuid(),
  carrier text not null check (carrier in ('jd', 'sf')),
  waybill text not null check (waybill ~ '^[A-Z0-9-]{6,40}$' and waybill ~ '[0-9]'),
  reference text not null default '' check (reference ~ '^[A-Za-z0-9._-]{0,64}$'),
  status text not null default 'registered'
    check (status in ('registered', 'in_transit', 'delivered', 'exception', 'cancelled')),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (carrier, waybill)
);

create index store_shipments_created_at_idx on store_shipments (created_at desc, id desc);

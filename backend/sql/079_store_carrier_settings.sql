create table store_carrier_settings (
  carrier text primary key check (carrier in ('jd', 'sf')),
  enabled boolean not null default false,
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  credentials jsonb not null default '{}'::jsonb check (jsonb_typeof(credentials) = 'object'),
  version integer not null default 1 check (version >= 1)
);

insert into store_carrier_settings (carrier) values ('jd'), ('sf');

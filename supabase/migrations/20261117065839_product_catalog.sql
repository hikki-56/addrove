-- Independent reference catalog. Intentionally empty; no import or stock linkage.
-- Filename version matches the applied Supabase migration history.
create table if not exists public.product_catalog (
  catalog_id uuid primary key default gen_random_uuid(),
  sku text not null,
  barcode text,
  product_name text not null,
  supplier text,
  category text,
  base_unit text,
  units_per_pack integer,
  moq numeric(14, 3),
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_catalog_sku_unique unique (sku),
  constraint product_catalog_barcode_unique unique (barcode),
  constraint product_catalog_sku_valid check (sku = btrim(sku) and sku <> ''),
  constraint product_catalog_barcode_valid check (
    barcode is null or (barcode = btrim(barcode) and barcode <> '')
  ),
  constraint product_catalog_name_valid check (btrim(product_name) <> ''),
  constraint product_catalog_units_per_pack_positive check (units_per_pack > 0),
  constraint product_catalog_moq_positive check (moq > 0 and moq <> 'NaN'::numeric)
);

comment on table public.product_catalog is
  'Independent product reference catalog; no automatic synchronization with inventory products.';
comment on column public.product_catalog.sku is
  'Verified product code stored as text to preserve leading zeroes.';
comment on column public.product_catalog.barcode is
  'Verified barcode stored as text; null when unknown. Must be unique when present.';
comment on column public.product_catalog.units_per_pack is
  'Number of base units in one pack; null when unknown. Separate from inventory units_per_carton.';
comment on column public.product_catalog.moq is
  'Minimum order quantity measured in base_unit; null when unknown.';
comment on column public.product_catalog.base_unit is
  'Unit for MOQ and pack contents, e.g. piece, set or kg; null when unknown.';

drop trigger if exists product_catalog_updated_at on public.product_catalog;
create trigger product_catalog_updated_at
  before update on public.product_catalog
  for each row execute function public.set_stockify_updated_at();

alter table public.product_catalog enable row level security;
revoke all on table public.product_catalog from public, anon, authenticated;
grant select, insert, update, delete on public.product_catalog to stockify_app;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'product_catalog'
      and policyname = 'stockify_server_access'
  ) then
    create policy stockify_server_access on public.product_catalog
      for all to stockify_app using (true) with check (true);
  end if;
end $$;

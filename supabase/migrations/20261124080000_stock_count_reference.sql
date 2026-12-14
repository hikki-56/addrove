create table public.stock_count_reference_files (
  id bigint generated always as identity primary key,
  warehouse_id text not null references public.warehouses,
  file_name text not null,
  row_count integer not null check (row_count > 0),
  unique (warehouse_id, id)
);
create index on public.stock_count_reference_files (warehouse_id, id desc);

create table public.stock_count_reference_items (
  file_id bigint not null references public.stock_count_reference_files,
  product_id text not null references public.products,
  shelf_code text not null,
  expected_qty numeric not null check (expected_qty >= 0),
  primary key (file_id, product_id, shelf_code)
);

alter table public.stock_count_rounds add column reference_id bigint,
  add foreign key (warehouse_id, reference_id) references public.stock_count_reference_files(warehouse_id, id);

alter table public.stock_count_reference_files enable row level security;
alter table public.stock_count_reference_items enable row level security;
revoke all on public.stock_count_reference_files, public.stock_count_reference_items from public, anon, authenticated;
grant select, insert on public.stock_count_reference_files, public.stock_count_reference_items to stockify_app;
create policy stockify_server_access on public.stock_count_reference_files for all to stockify_app using (true) with check (true);
create policy stockify_server_access on public.stock_count_reference_items for all to stockify_app using (true) with check (true);

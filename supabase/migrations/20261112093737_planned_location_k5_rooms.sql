-- K5 has seven independent rooms A-G. Other warehouse prefixes are unchanged.
-- Replace constraints atomically; no rows or live location tables are modified.
alter table public.planned_locations
  drop constraint if exists planned_locations_warehouse_prefix_check,
  drop constraint if exists planned_locations_position_unique,
  add constraint planned_locations_warehouse_prefix_check check (
    (warehouse_prefix ~ '^K[1-46]$'
      and warehouse_id = 'wh-0' || substring(warehouse_prefix from 2))
    or (warehouse_id = 'wh-05' and warehouse_prefix ~ '^K5[A-G]$')
  ),
  add constraint planned_locations_position_unique
    unique (warehouse_id, warehouse_prefix, block_number, rack_side, shelf_level);

comment on column public.planned_locations.warehouse_prefix is
  'K1-K4 = matching warehouses; K5A-K5G = rooms A-G in wh-05; K6 = office (wh-06).';

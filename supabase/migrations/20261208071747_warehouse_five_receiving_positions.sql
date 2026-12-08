-- Receipts and approved stock movements both resolve these count positions by location_code.
insert into public.locations (warehouse_id, location_code, location_name)
select w.warehouse_id, format('ห้อง %s ชั้น %s', room, floor), format('ห้อง %s ชั้น %s', room, floor)
from public.warehouses w
cross join generate_series(1, 7) room
cross join generate_series(1, 2) floor
where w.warehouse_id in ('wh-05', 'wh-5')
on conflict (warehouse_id, location_code) do nothing;

-- Fresh databases can import the warehouse master after running migrations.
create or replace function public.seed_warehouse_five_receiving_positions()
returns trigger language plpgsql set search_path = '' as $$
begin
  insert into public.locations (warehouse_id, location_code, location_name)
  select new.warehouse_id, format('ห้อง %s ชั้น %s', room, floor), format('ห้อง %s ชั้น %s', room, floor)
  from generate_series(1, 7) room cross join generate_series(1, 2) floor
  on conflict (warehouse_id, location_code) do nothing;
  return new;
end;
$$;

create or replace trigger seed_warehouse_five_receiving_positions
after insert on public.warehouses
for each row when (new.warehouse_id in ('wh-05', 'wh-5'))
execute function public.seed_warehouse_five_receiving_positions();

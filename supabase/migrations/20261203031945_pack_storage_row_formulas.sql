-- The formula-rendered Google Sheets export repeats every non-formula cell.
-- A JSON true represents a formula row identical to the current cells.
-- SQL NULL continues to mean that there was no formula snapshot.
create or replace function public.pack_storage_row_formulas()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' then
    if old.formulas = 'true'::jsonb and new.formulas = 'true'::jsonb
       and new.cells is distinct from old.cells then
      new.formulas := old.cells;
    end if;
  end if;
  if new.formulas = new.cells then
    new.formulas := 'true'::jsonb;
  end if;
  return new;
end;
$$;

create or replace trigger pack_storage_row_formulas
before insert or update of cells, formulas on public.storage_rows
for each row execute function public.pack_storage_row_formulas();

update public.storage_rows set formulas = 'true'::jsonb where formulas = cells;

comment on column public.storage_rows.formulas is
  'Original formula-rendered row. JSON true means identical to cells; SQL NULL means no snapshot.';

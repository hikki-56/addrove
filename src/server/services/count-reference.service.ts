import { query } from "@/server/repositories/postgres/database";
import { CountProblem } from "./count-problem";
import type { CountReferenceFile, CountReferenceRow, LiveCountRow, ProductComparison } from "@/types/count-round";

export function liveCountRows() {
  return query<LiveCountRow>(`
    with latest as (
      select distinct on (e.round_id, e.shelf_code, e.product_id)
        e.round_id, e.product_id, e.quantity, e.counted_at, e.counter_name, e.request_id
      from stock_count_rounds r join stock_count_entries e using (round_id)
      where r.closed_at is null
      order by e.round_id, e.shelf_code, e.product_id, e.revision desc
    ), totals as (
      select round_id, product_id, sum(quantity) counted, max(counted_at) counted_at,
        (array_agg(counter_name order by counted_at desc, request_id desc))[1] counter_name
      from latest group by round_id, product_id
    )
    select w.warehouse_name, r.round_id, r.reference_id, t.counted, t.counted_at, t.counter_name,
      p.product_id, p.sku, p.product_name, p.base_unit,
      (select sum(i.expected_qty) from stock_count_reference_items i
       where i.file_id = r.reference_id and i.product_id = t.product_id) expected
    from totals t join stock_count_rounds r using (round_id)
      join warehouses w using (warehouse_id) join products p using (product_id)
    where w.active order by t.counted_at desc, r.round_id, p.sku`);
}

export async function warehouseReference(warehouse: string) {
  const [file] = await query<CountReferenceFile>(`select id, file_name, row_count from stock_count_reference_files
    where warehouse_id=$1 order by id desc limit 1`, [warehouse]);
  return file ?? null;
}

// Called inside the count command transaction. Validate every row before publishing the file.
export async function importCountReference(warehouse: string, name: string, rows: CountReferenceRow[]) {
  const [wh] = await query<{ warehouse_name: string; warehouse_code: string }>(
    "select warehouse_name, warehouse_code from warehouses where warehouse_id=$1 and active", [warehouse]);
  if (!wh) throw new CountProblem("ไม่พบโกดังที่เปิดใช้งาน", 400);
  const aliases = [warehouse, wh.warehouse_code, wh.warehouse_name].map(s => s.trim().toUpperCase());
  const foreign = rows.find(r => r.warehouse && !aliases.includes(r.warehouse.toUpperCase()));
  if (foreign) throw new CountProblem(`แถว ${foreign.row} เป็นข้อมูลของโกดังอื่น`, 400);

  const resolved = await query<{ row: number; product_id: string | null; shelf_code: string | null; quantity: number }>(`
    with src as (select * from jsonb_to_recordset($1::jsonb) as r(row int, code text, shelf text, quantity numeric)),
    products_by_code as (
      select upper(sku) code, product_id from products where active
      union select upper(barcode), product_id from products where active and barcode <> ''
    )
    select src.row, p.product_id, src.shelf shelf_code, src.quantity from src
      left join (select code, min(product_id) product_id from products_by_code group by code having count(*)=1) p
        on p.code=upper(src.code)
    order by src.row`, [JSON.stringify(rows)]);
  for (const item of resolved) {
    const prefix = `แถว ${item.row}`;
    if (!item.product_id) throw new CountProblem(`${prefix} ไม่พบสินค้าหรือรหัสตรงกับหลายสินค้า`, 400);
  }
  const [file] = await query<CountReferenceFile>(`insert into stock_count_reference_files(warehouse_id,file_name,row_count)
    values($1,$2,$3) returning id,file_name,row_count`, [warehouse, name, rows.length]);
  await query(`insert into stock_count_reference_items(file_id,product_id,shelf_code,expected_qty)
    select $1, product_id, shelf_code, sum(quantity) from jsonb_to_recordset($2::jsonb)
    as r(product_id text, shelf_code text, quantity numeric) group by product_id, shelf_code`, [file.id, JSON.stringify(resolved)]);
  await query("update stock_count_rounds set reference_id=$2 where warehouse_id=$1 and closed_at is null", [warehouse, file.id]);
  return file;
}

export async function productComparison(round: string, reference: number | null, product: string): Promise<ProductComparison> {
  const shelves = await query<ProductComparison["shelves"][number]>(`
    with expected as (select shelf_code, expected_qty from stock_count_reference_items where file_id=$1 and product_id=$2),
    counted as (select distinct on(shelf_code) shelf_code, quantity counted_qty from stock_count_entries
      where round_id=$3 and product_id=$2 order by shelf_code, revision desc)
    select shelf_code, expected_qty, counted_qty from expected full join counted using(shelf_code) order by shelf_code`,
    [reference, product, round]);
  return { hasReference: reference !== null, shelves };
}

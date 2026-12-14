import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const migration = fs.readFileSync(path.join(__dirname,
  "../supabase/migrations/20261117065839_product_catalog.sql"), "utf8");
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role stockify_app;
    create function public.set_stockify_updated_at() returns trigger
    language plpgsql as $$ begin new.updated_at = now(); return new; end; $$;
  `);
  await db.exec(migration);
}, 30000);

afterAll(async () => { await db.close(); });

test("catalog starts empty, preserves leading zeroes and survives migration replay", async () => {
  expect((await db.query("select * from product_catalog")).rows).toEqual([]);
  await db.query(`insert into product_catalog (sku, barcode, product_name, updated_at)
    values ('000123', '0012345678901', 'สินค้าอ้างอิง', '2000-01-01')`);
  await db.exec(migration);
  const { rows } = await db.query("select sku, barcode, units_per_pack, moq from product_catalog");
  expect(rows).toEqual([{ sku: "000123", barcode: "0012345678901", units_per_pack: null, moq: null }]);
  await db.exec("update product_catalog set supplier = 'ผู้จำหน่าย' where sku = '000123'");
  const updated = await db.query<{ changed: boolean }>(
    "select updated_at > '2000-01-01'::timestamptz as changed from product_catalog where sku = '000123'");
  expect(updated.rows[0].changed).toBe(true);
});

test("rejects duplicate codes and barcodes while allowing multiple unknown barcodes", async () => {
  await expect(db.query("insert into product_catalog (sku, product_name) values ('000123', 'Duplicate')"))
    .rejects.toThrow("product_catalog_sku_unique");
  await expect(db.query("insert into product_catalog (sku, barcode, product_name) values ('OTHER', '0012345678901', 'Duplicate')"))
    .rejects.toThrow("product_catalog_barcode_unique");
  await db.exec("insert into product_catalog (sku, product_name) values ('UNKNOWN-1', 'One'), ('UNKNOWN-2', 'Two')");
});

test.each([
  ["sku", "  ", "product_catalog_sku_valid"],
  ["barcode", "", "product_catalog_barcode_valid"],
  ["product_name", " ", "product_catalog_name_valid"],
  ["units_per_pack", 0, "product_catalog_units_per_pack_positive"],
  ["units_per_pack", -1, "product_catalog_units_per_pack_positive"],
  ["moq", 0, "product_catalog_moq_positive"],
  ["moq", -1, "product_catalog_moq_positive"],
  ["moq", "NaN", "product_catalog_moq_positive"],
])("rejects invalid %s: %s", async (column, value, constraint) => {
  // Column names are fixed test cases, never user input.
  await expect(db.query(`update product_catalog set ${column} = $1 where sku = '000123'`, [value]))
    .rejects.toThrow(constraint);
});

test("only the server role can access catalog rows", async () => {
  const result = await db.query<{ relrowsecurity: boolean }>(
    "select relrowsecurity from pg_class where oid = 'product_catalog'::regclass");
  expect(result.rows[0].relrowsecurity).toBe(true);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    try {
      await expect(db.query("select * from product_catalog")).rejects.toThrow("permission denied");
      await expect(db.query("insert into product_catalog (sku, product_name) values ('PUBLIC', 'Denied')"))
        .rejects.toThrow("permission denied");
    } finally {
      await db.exec("reset role");
    }
  }
  await db.exec("set role stockify_app");
  try {
    await db.exec("insert into product_catalog (sku, product_name, units_per_pack, moq, base_unit) values ('SERVER', 'Server record', 12, 24.5, 'kg')");
    await db.exec("update product_catalog set moq = 48 where sku = 'SERVER'");
    expect((await db.query("select moq::text from product_catalog where sku = 'SERVER'")).rows)
      .toEqual([{ moq: "48.000" }]);
    await db.exec("delete from product_catalog where sku = 'SERVER'");
  } finally {
    await db.exec("reset role");
  }
});

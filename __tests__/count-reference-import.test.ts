import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { QueryResultRow } from "pg";
import { readReferenceFile } from "@/app/(dashboard)/stock-counts/_lib/reference-file";
import { productTotals } from "@/lib/count-comparison";
import { PostgresStockRepository } from "@/server/repositories/postgres/stock.repository";
import { query, withDatabaseTransaction } from "@/server/repositories/postgres/database";
import { referenceEdit, editCountReference, referenceItems, dailyComparison, importCountReference, productComparison, warehouseReference } from "@/server/services/count-reference.service";
import { correctCount, correctionCommand } from "@/server/services/count-correction.service";
import { countReport, findCountProduct, submitCount } from "@/server/services/count-round.service";

let mockDb: PGlite;
let mockConnectionTail = Promise.resolve();
jest.mock("pg", () => {
    const actual = jest.requireActual<typeof import("pg")>("pg");
    const execute = async (sql: string, values?: unknown[]) => {
        const result = await mockDb.query<QueryResultRow>(sql, values);
        const rows = result.rows.map(row => Object.fromEntries(result.fields.map(field => {
            const value = row[field.name];
            return [field.name, value instanceof Date ? value.toISOString() : typeof value === "string" ? actual.types.getTypeParser(field.dataTypeID)(value) : value];
        })));
        return { rows };
    };
    return { ...actual, Pool: class {
            query = execute;
            on() { return this; }
            async connect() {
                const previous = mockConnectionTail;
                let release!: () => void;
                mockConnectionTail = new Promise<void>(resolve => { release = resolve; });
                await previous;
                return { query: execute, release };
            }
        } };
});

const repo = new PostgresStockRepository();
const root = path.join(__dirname, "..");
const oldDriver = process.env.STORAGE_DRIVER;
const oldUrl = process.env.DATABASE_URL;

beforeAll(async () => {
    process.env.STORAGE_DRIVER = "postgres";
    process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
    mockDb = new PGlite();
    await mockDb.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE stockify_app;");
    for (const file of fs.readdirSync(path.join(root, "supabase/migrations")).filter(file => file.endsWith(".sql")).sort()) {
        await mockDb.exec(fs.readFileSync(path.join(root, "supabase/migrations", file), "utf8").replace("create extension if not exists pgcrypto;", ""));
    }
}, 30000);

afterAll(async () => {
    await mockDb.close();
    if (oldDriver === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = oldDriver;
    if (oldUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldUrl;
});

test("importing the real warehouse CSV stores unmatched codes and compares them when scanned", async () => {
    const warehouse = "wh-ref-csv";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'REFCSV','CSV reference')", [warehouse]);
    const known = await repo.products.create({
        sku: "0สบ-120-4", product_name: "สบู่ทดสอบ", category: "test", barcode: "0SAB-120-4",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const bytes = fs.readFileSync(path.join(__dirname, "fixtures/warehouse-stock-report-wh5.csv"));
    const rows = await readReferenceFile(new File([bytes], "warehouse-stock-report-wh5.csv"));
    expect(rows).toHaveLength(120);
    expect(rows.find(r => r.code === "KBK-40S3")).toEqual(expect.objectContaining({ row: 81, code: "KBK-40S3", quantity: 2376 }));

    const file = await withDatabaseTransaction(() => importCountReference(warehouse, "warehouse-stock-report-wh5.csv", rows));
    expect(file.row_count).toBe(120);
    expect(file.unmatched_count).toBe(119);
    expect((await warehouseReference(warehouse))?.unmatched_count).toBe(119);

    const knownCmp = await productComparison(warehouse, known.product_id);
    expect(knownCmp.hasReference).toBe(true);
    expect(knownCmp.shelves).toEqual([expect.objectContaining({ expected_qty: 20240 })]);

    const late = await repo.products.create({
        sku: "kbk-40s3", product_name: "กุญแจคีย์ไลค์", category: "test", barcode: "BAR-KBK-40S3-LATE",
        base_unit: "ชุด", minimum_stock: 0, description: "",
    });
    const lateCmp = await productComparison(warehouse, late.product_id);
    expect(lateCmp.shelves).toEqual([expect.objectContaining({ expected_qty: 2376 })]);

    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const report = await dailyComparison(warehouse, day, []);
    expect(report.totals).toHaveLength(120);
    expect(report.totals.find(t => t.product_id === late.product_id)).toEqual(expect.objectContaining({ expected: 2376, sku: "kbk-40s3" }));
    expect(report.totals.filter(t => /kbk-40s3/i.test(t.sku))).toHaveLength(1);
    expect(report.totals.find(t => t.product_id === known.product_id)).toEqual(expect.objectContaining({ expected: 20240 }));
});

test("ambiguous file codes are stored and do not crash or double-count daily totals", async () => {
    const warehouse = "wh-ref-ambig";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'REFAMB','Ambiguous reference')", [warehouse]);
    const first = await repo.products.create({
        sku: "FOO-AMB", product_name: "Foo", category: "test", barcode: "AMB-CODE",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const second = await repo.products.create({
        sku: "AMB-CODE", product_name: "Bar", category: "test", barcode: "BAR-AMB",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const file = await withDatabaseTransaction(() => importCountReference(warehouse, "ambig.csv", [
        { row: 2, code: "AMB-CODE", shelf: "", quantity: 10 },
        { row: 3, code: "  unique-1 ", shelf: "", quantity: 4 },
    ]));
    expect(file).toEqual(expect.objectContaining({ row_count: 2, unmatched_count: 2 }));

    const unique = await repo.products.create({
        sku: "UNIQUE-1", product_name: "Unique", category: "test", barcode: "U1",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    expect((await productComparison(warehouse, unique.product_id)).shelves).toEqual([
        expect.objectContaining({ expected_qty: 4 }),
    ]);
    expect((await productComparison(warehouse, first.product_id)).shelves).toEqual([
        expect.objectContaining({ expected_qty: 10 }),
    ]);
    expect((await productComparison(warehouse, second.product_id)).shelves).toEqual([
        expect.objectContaining({ expected_qty: 10 }),
    ]);

    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const report = await dailyComparison(warehouse, day, []);
    expect(report.totals.filter(t => t.expected === 10)).toEqual([
        expect.objectContaining({ product_id: "AMB-CODE", sku: "AMB-CODE", expected: 10 }),
    ]);
    expect(report.totals.find(t => t.product_id === unique.product_id)?.expected).toBe(4);
});

test("comparison includes scans recorded before the reference file is uploaded", async () => {
    const warehouse = "wh-late-cmp";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'LATECMP','Late comparison')", [warehouse]);
    await query("insert into locations(location_id,warehouse_id,location_code) values('late-cmp-a',$1,'A')", [warehouse]);
    const product = await repo.products.create({
        sku: "LATE-SKU", product_name: "นับก่อนไฟล์", category: "test", barcode: "LATE-BAR",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const actor = { id: "late-staff", username: "Counter", role: "ADMIN" as const, correlationId: randomUUID() };
    const saved = await submitCount({
        action: "submit", warehouse, product: product.product_id, shelf: "A", quantity: 5, request: randomUUID(),
    }, actor);
    expect(saved.totals).toBeNull();

    const file = await withDatabaseTransaction(() => importCountReference(warehouse, "late.csv", [
        { row: 2, code: "LATE-SKU", shelf: "", quantity: 8 },
    ]));
    expect(file.unmatched_count).toBe(0);

    const comparison = await productComparison(warehouse, product.product_id);
    expect(comparison.hasReference).toBe(true);
    expect(productTotals(comparison)).toEqual({ expected: 8, counted: 5 });

    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const report = await dailyComparison(warehouse, day, await countReport(warehouse, day));
    expect(report.reference?.id).toBe(file.id);
    expect(report.totals).toEqual([expect.objectContaining({ sku: "LATE-SKU", expected: 8, counted: 5 })]);

    const replaced = await withDatabaseTransaction(() => importCountReference(warehouse, "late-replaced.csv", [
        { row: 2, code: "LATE-SKU", shelf: "", quantity: 10 },
    ]));
    const afterReplace = await dailyComparison(warehouse, day, await countReport(warehouse, day));
    expect(afterReplace.reference?.id).toBe(replaced.id);
    expect(afterReplace.totals).toEqual([expect.objectContaining({ sku: "LATE-SKU", expected: 10, counted: 5 })]);
});

test("a later upload still compares against earlier scans in the open round on a previous date", async () => {
    const warehouse = "wh-late-yday";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'LATEYDAY','Late yesterday')", [warehouse]);
    await query("insert into locations(location_id,warehouse_id,location_code) values('late-yday-a',$1,'A')", [warehouse]);
    const product = await repo.products.create({
        sku: "YDAY-SKU", product_name: "นับเมื่อวาน", category: "test", barcode: "YDAY-BAR",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const actor = { id: "yday-staff", username: "Counter", role: "ADMIN" as const, correlationId: randomUUID() };
    await submitCount({
        action: "submit", warehouse, product: product.product_id, shelf: "A", quantity: 3, request: randomUUID(),
    }, actor);
    await query(`update stock_count_entries set counted_at = (((now() at time zone 'Asia/Bangkok')::date - 1)::timestamp at time zone 'Asia/Bangkok')
      where product_id=$1`, [product.product_id]);

    await withDatabaseTransaction(() => importCountReference(warehouse, "yday.csv", [
        { row: 2, code: "YDAY-SKU", shelf: "", quantity: 7 },
    ]));

    const bangkok = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const [y, m, d] = bangkok.split("-").map(Number);
    const ydayDate = new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
    ydayDate.setUTCDate(ydayDate.getUTCDate() - 1);
    const yday = ydayDate.toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });

    const todayReport = await dailyComparison(warehouse, bangkok, await countReport(warehouse, bangkok));
    expect(todayReport.entries).toHaveLength(0);
    expect(todayReport.totals).toEqual([expect.objectContaining({ sku: "YDAY-SKU", expected: 7, counted: 3 })]);

    const ydayReport = await dailyComparison(warehouse, yday, await countReport(warehouse, yday));
    expect(ydayReport.entries).toHaveLength(1);
    expect(ydayReport.totals).toEqual([expect.objectContaining({ sku: "YDAY-SKU", expected: 7, counted: 3 })]);

    const live = await productComparison(warehouse, product.product_id);
    expect(productTotals(live)).toEqual({ expected: 7, counted: 3 });

    const scans = todayReport.totals[0].editableEntries!;
    expect(scans).toEqual(ydayReport.entries);
    const removal = { action: "delete" as const, warehouse, request: scans[0].request_id, version: scans[0].edit_version };
    await correctCount(removal, actor);
    expect(await countReport(warehouse, yday)).toHaveLength(0);
    const after = await dailyComparison(warehouse, bangkok, []);
    expect(after.totals[0]).toMatchObject({ expected: 7, counted: null });
    expect(after.totals[0].editableEntries).toBeUndefined();
    expect(productTotals(await productComparison(warehouse, product.product_id))).toEqual({ expected: 7, counted: null });
});

test("a reference file code that is a product barcode is compared as that product", async () => {
    const warehouse = "wh-bar-code";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'BARCODE','Barcode code')", [warehouse]);
    const product = await repo.products.create({
        sku: "SKU-BAR-1", product_name: "จับคู่บาร์โค้ด", category: "test", barcode: "8851234567890",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const file = await withDatabaseTransaction(() => importCountReference(warehouse, "barcode-as-code.csv", [
        { row: 2, code: " 8851234567890 ", shelf: "", quantity: 4 },
    ]));
    expect(file).toEqual(expect.objectContaining({ row_count: 1, unmatched_count: 0 }));
    const comparison = await productComparison(warehouse, product.product_id);
    expect(productTotals(comparison)).toEqual({ expected: 4, counted: null });
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const report = await dailyComparison(warehouse, day, []);
    expect(report.totals).toEqual([expect.objectContaining({ product_id: product.product_id, sku: "SKU-BAR-1", expected: 4 })]);
});

test("scanning a barcode matches a reference row stored by sku", async () => {
    const warehouse = "wh-bar-scan";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'BARSCAN','Barcode scan')", [warehouse]);
    const product = await repo.products.create({
        sku: "SKU-BAR-2", product_name: "สแกนบาร์โค้ด", category: "test", barcode: "BAR-SCAN-2",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    await withDatabaseTransaction(() => importCountReference(warehouse, "sku-rows.csv", [
        { row: 2, code: "sku-bar-2", shelf: "", quantity: 6 },
    ]));
    const scanned = await findCountProduct(" bar-scan-2 ");
    expect(scanned.product_id).toBe(product.product_id);
    expect(productTotals(await productComparison(warehouse, scanned.product_id))).toEqual({ expected: 6, counted: null });
});

test("a reference file barcode column is used when the product code does not match", async () => {
    const warehouse = "wh-bar-col";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'BARCOL','Barcode column')", [warehouse]);
    const product = await repo.products.create({
        sku: "SKU-BAR-3", product_name: "คอลัมน์บาร์โค้ด", category: "test", barcode: "8859990001112",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const parsed = await readReferenceFile(new File([
        "รหัสสินค้า,บาร์โค้ด,จำนวน\nWRONG-SKU,8859990001112,9\n",
    ], "with-barcode.csv"));
    expect(parsed).toEqual([
        { row: 2, code: "WRONG-SKU", barcode: "8859990001112", shelf: "", quantity: 9 },
    ]);
    const file = await withDatabaseTransaction(() => importCountReference(warehouse, "with-barcode.csv", parsed));
    expect(file.unmatched_count).toBe(0);
    expect(productTotals(await productComparison(warehouse, product.product_id))).toEqual({ expected: 9, counted: null });
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const report = await dailyComparison(warehouse, day, []);
    expect(report.totals).toEqual([expect.objectContaining({ product_id: product.product_id, sku: "SKU-BAR-3", expected: 9 })]);
});

test("admin corrections replace one scan only and preserve retries, conflicts and history", async () => {
    const warehouse = "wh-edit";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'EDIT','Edit')", [warehouse]);
    await query("insert into locations(location_id,warehouse_id,location_code) values('edit-a',$1,'A'),('edit-b',$1,'B')", [warehouse]);
    const product = await repo.products.create({
        sku: "EDIT-SKU", product_name: "Correctable", category: "test", barcode: "EDIT-BAR",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const admin = { id: "admin-edit", username: "Editor", role: "ADMIN" as const, correlationId: randomUUID() };
    const staff = { ...admin, id: "staff-edit", username: "Counter", role: "WAREHOUSE_STAFF" as const, warehouseAccess: warehouse };
    const scan = { action: "submit" as const, warehouse, product: product.product_id, shelf: "A", quantity: 7, request: randomUUID() };
    await submitCount(scan, staff);
    const cmd = correctionCommand.parse({ action: "correct", warehouse, request: scan.request, version: 0, quantity: 4.125 });
    await expect(correctCount(cmd, staff)).rejects.toMatchObject({ status: 403 });
    await expect(correctCount({ ...cmd, warehouse: "wh-other" }, admin)).rejects.toMatchObject({ status: 404 });
    await submitCount({ ...scan, request: randomUUID(), quantity: 2 }, staff);
    await submitCount({ ...scan, request: randomUUID(), quantity: 3, shelf: "B" }, staff);
    await withDatabaseTransaction(() => importCountReference(warehouse, "edit.csv", [
        { row: 2, code: product.sku, shelf: "", quantity: 5 },
    ]));
    await correctCount(cmd, admin);
    await expect(correctCount({ ...cmd, quantity: 1 }, admin)).rejects.toMatchObject({ status: 409 });
    await submitCount(scan, staff);
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const entries = await countReport(warehouse, day);
    expect(entries).toHaveLength(3);
    const edited = entries.find(e => e.request_id === scan.request)!;
    expect(edited).toMatchObject({ quantity: 4.125, editable: true, counter_name: "Counter" });
    expect(productTotals(await productComparison(warehouse, product.product_id)).counted).toBe(9.125);
    await correctCount({ ...cmd, version: edited.edit_version, quantity: 0 }, admin);
    const report = await dailyComparison(warehouse, day, await countReport(warehouse, day));
    expect(report.totals[0]).toMatchObject({ expected: 5, counted: 5 });
    expect(report.entries.find(e => e.request_id === scan.request)?.quantity).toBe(0);
    const history = await query("select cells from storage_rows join storage_tabs using(tab_id) where name='StockCountCorrections/wh-edit' order by row_no");
    expect(history.map(r => r.cells.slice(1, 4))).toEqual([[4.125, 7, admin.id], [0, 4.125, admin.id]]);
    const other = report.entries.find(e => e.shelf_code === "B")!;
    const removal = correctionCommand.parse({ action: "delete", warehouse, request: other.request_id, version: other.edit_version });
    await expect(correctCount(removal, staff)).rejects.toMatchObject({ status: 403 });
    await expect(correctCount({ ...removal, warehouse: "wh-other" }, admin)).rejects.toMatchObject({ status: 404 });
    await expect(correctCount({ ...removal, request: scan.request }, admin)).rejects.toMatchObject({ status: 409 });
    await expect(correctCount(removal, admin)).resolves.toEqual({ deleted: true });
    await expect(correctCount(removal, admin)).rejects.toMatchObject({ status: 409 });
    await submitCount({ ...scan, request: other.request_id, shelf: "B", quantity: 3 }, staff);
    const kept = await countReport(warehouse, day);
    expect(kept.map(e => e.quantity).sort()).toEqual([0, 2]);
    expect((await dailyComparison(warehouse, day, kept)).totals[0].counted).toBe(2);
    expect(productTotals(await productComparison(warehouse, product.product_id)).counted).toBe(2);
    const [deleted] = await query("select cells from storage_rows join storage_tabs using(tab_id) where name='StockCountCorrections/wh-edit' order by row_no desc limit 1");
    expect(deleted.cells).toEqual([other.request_id, 0, 3, admin.id, admin.username, expect.any(String), "delete"]);
    await query("update stock_count_rounds set closed_at=now() where warehouse_id=$1", [warehouse]);
    await expect(correctCount({ ...removal, request: scan.request }, admin)).rejects.toThrow("รอบนี้จบแล้ว");
    await expect(correctCount({ ...cmd, version: report.entries.find(e => e.request_id === scan.request)!.edit_version }, admin))
        .rejects.toThrow("รอบนี้จบแล้ว");
});

test("an ambiguous file barcode is stored without double-counting daily totals", async () => {
    const warehouse = "wh-bar-ambig";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'BARAMB','Ambiguous barcode')", [warehouse]);
    const first = await repo.products.create({
        sku: "FOO-BAR", product_name: "Foo", category: "test", barcode: "SHARE-BAR",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const second = await repo.products.create({
        sku: "SHARE-BAR", product_name: "Bar", category: "test", barcode: "OTHER-BAR",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const file = await withDatabaseTransaction(() => importCountReference(warehouse, "ambig-bar.csv", [
        { row: 2, code: "SHARE-BAR", shelf: "", quantity: 5 },
    ]));
    expect(file.unmatched_count).toBe(1);
    expect((await productComparison(warehouse, first.product_id)).shelves).toEqual([
        expect.objectContaining({ expected_qty: 5 }),
    ]);
    expect((await productComparison(warehouse, second.product_id)).shelves).toEqual([
        expect.objectContaining({ expected_qty: 5 }),
    ]);
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const report = await dailyComparison(warehouse, day, []);
    expect(report.totals.filter(t => t.expected === 5)).toEqual([
        expect.objectContaining({ product_id: "SHARE-BAR", sku: "SHARE-BAR", expected: 5 }),
    ]);
});

test("admins can update the latest Express file without overwriting scans or prior dates", async () => {
    const warehouse = "wh-ref-edit";
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'REFEDIT','Reference edit')", [warehouse]);
    await query("insert into locations(location_id,warehouse_id,location_code) values('ref-edit-a',$1,'A')", [warehouse]);
    const product = await repo.products.create({
        sku: "REF-EDIT-SKU", product_name: "Reference", category: "test", barcode: "REF-EDIT-BAR",
        base_unit: "ชิ้น", minimum_stock: 0, description: "",
    });
    const admin = { id: "admin-ref-edit", username: "Editor", role: "ADMIN" as const, correlationId: randomUUID() };
    const staff = { ...admin, id: "staff-ref-edit", role: "WAREHOUSE_STAFF" as const, warehouseAccess: warehouse };
    const file = await withDatabaseTransaction(() => importCountReference(warehouse, "edit.csv", [
        { row: 2, code: product.sku, shelf: "A", quantity: 3 },
        { row: 3, code: product.barcode, shelf: "A", quantity: 2 },
        { row: 4, code: product.sku, shelf: "", quantity: 1 },
        { row: 5, code: "unknown-ref", shelf: "", quantity: 7 },
    ]));
    await query("update storage_rows set cells=jsonb_set(cells,'{3}',to_jsonb('2020-01-01'::text)) where tab_id=(select tab_id from storage_tabs where name=$1)", ["StockCountReferences/" + warehouse]);
    await submitCount({ action: "submit", warehouse, product: product.product_id, shelf: "A", quantity: 2, request: randomUUID() }, staff);
    const items = await referenceItems(file.id, product.product_id);
    expect(items.map(i => [i.shelf_code, i.expected_qty])).toEqual([["", 1], ["A", 5]]);
    const cmd = referenceEdit.parse({ action: "edit-reference", warehouse, fileId: file.id, row: items[1].row_no, quantity: 1.125 });
    for (const quantity of [-1, 0.0001]) expect(referenceEdit.safeParse({ ...cmd, quantity }).success).toBe(false);
    await expect(editCountReference(cmd, staff)).rejects.toMatchObject({ status: 403 });
    await expect(editCountReference({ ...cmd, warehouse: "another" }, admin)).rejects.toMatchObject({ status: 409 });
    await expect(editCountReference({ ...cmd, row: 500 }, admin)).rejects.toMatchObject({ status: 404 });
    const saved = await editCountReference(cmd, admin);
    await expect(editCountReference(cmd, admin)).rejects.toMatchObject({ status: 409 });
    expect(productTotals(await productComparison(warehouse, product.product_id))).toEqual({ expected: 2.125, counted: 2 });
    const next = await editCountReference({ ...cmd, fileId: saved.id, row: items[0].row_no, quantity: 0 }, admin);
    expect(next).toMatchObject({ file_name: "edit.csv", row_count: 4, unmatched_count: 1 });
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
    const totals = (await dailyComparison(warehouse, today, [])).totals;
    expect(totals.find(t => t.sku === product.sku)).toMatchObject({ expected: 1.125, counted: 2 });
    expect(totals.find(t => t.sku === "unknown-ref")?.expected).toBe(7);
    const old = await dailyComparison(warehouse, "2020-01-01", []);
    expect(old.totals.find(t => t.sku === product.sku)?.expected).toBe(6);
});

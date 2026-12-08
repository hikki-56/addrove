import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { dailyComparison, importCountReference } from "@/server/services/count-reference.service";
import { countReport, submitCount } from "@/server/services/count-round.service";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { QueryResultRow } from "pg";
import { PostgresStockRepository } from "@/server/repositories/postgres/stock.repository";
import { query, withDatabaseTransaction } from "@/server/repositories/postgres/database";
import { appendRows, readSheet, updateRow } from "@/server/google-sheets/client";
import { withStorageRequest } from "@/server/storage-transaction";
import { createJobs, submitJobs, startJob, reportProduction, deleteDraft, getJobDetail } from "@/server/production/production-job.service";
import { createProductWithStock } from "@/server/services/create-product";
import { submitTransferMove, completeTransfer } from "@/server/services/stock/transfer-stock";
import { listBomFormulasForEditor, updateBomFormula } from "@/server/production/bom-editor.service";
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

test("BOM editor adds, updates and removes materials using real catalog names", async () => {
    const bomId = "BOM-EDITOR-SAVE-REGRESSION";
    const skus = ["BOM-EDITOR-RM-1", "BOM-EDITOR-RM-2"];
    for (const sku of skus) {
        await repo.products.create({ sku, product_name: `Catalog ${sku}`, barcode: `BAR-${sku}`, category: "test", base_unit: "ชิ้น", minimum_stock: 0, description: "" });
    }
    await query("INSERT INTO bom_formulas(bom_id,fg_sku,fg_name,fg_unit,base_qty) VALUES($1,'TEST','Empty test formula','ชิ้น',1)", [bomId]);
    const reload = async () => (await listBomFormulasForEditor()).find(f => f.bom_id === bomId)!;
    try {
        const empty = await reload();
        expect(empty.items).toEqual([]);
        expect(empty.edited_at).toBeNull();
        await expect(withDatabaseTransaction(async () => {
            await updateBomFormula({ bom_id: bomId, revision: empty.revision, unit: "ชิ้น", base_qty: 1,
                items: [{ sku: skus[0], qty: 1, unit: "ชิ้น", waste_percentage: 0, is_primary: 1 }] });
            throw new Error("Simulated failed save");
        })).rejects.toThrow("Simulated failed save");
        expect(await reload()).toEqual(empty);
        await withDatabaseTransaction(() => updateBomFormula({ bom_id: bomId, revision: empty.revision, unit: "ชิ้น", base_qty: 1,
            items: [{ sku: skus[0], name: "Untrusted browser name", qty: 2, unit: "ชิ้น", waste_percentage: 0, is_primary: 1 }] }));
        const added = await reload();
        expect(added.edited_at).not.toBeNull();
        expect(Number.isFinite(Date.parse(added.edited_at!))).toBe(true);
        expect(added.items).toHaveLength(1);
        expect(added.items[0]).toMatchObject({ sku: skus[0], name: `Catalog ${skus[0]}`, qty: 2 });
        const itemId = added.items[0].item_id;
        await withDatabaseTransaction(() => updateBomFormula({ bom_id: bomId, revision: added.revision, unit: "ชิ้น", base_qty: 1,
            items: [{ ...added.items[0], qty: 3 }, { sku: skus[1], qty: 5, unit: "ชิ้น", waste_percentage: 0, is_primary: 0 }] }));
        const updated = await reload();
        expect(updated.items).toHaveLength(2);
        expect(updated.items.find(i => i.sku === skus[0])).toMatchObject({ item_id: itemId, qty: 3, name: `Catalog ${skus[0]}` });
        expect(updated.items.find(i => i.sku === skus[1])).toMatchObject({ qty: 5, name: `Catalog ${skus[1]}` });
        expect((await query("SELECT rm_barcode FROM bom_formula_items WHERE bom_id=$1 ORDER BY rm_sku", [bomId])).map(r => r.rm_barcode)).toEqual(skus.map(sku => `BAR-${sku}`));
        await withDatabaseTransaction(() => updateBomFormula({ bom_id: bomId, revision: updated.revision, unit: "ชิ้น", base_qty: 1,
            items: [{ ...updated.items.find(i => i.sku === skus[0])!, qty: 4 }] }));
        const final = await reload();
        expect(final.items).toHaveLength(1);
        expect(final.items[0]).toMatchObject({ item_id: itemId, sku: skus[0], qty: 4 });
        await expect(withDatabaseTransaction(() => updateBomFormula({ bom_id: bomId, revision: final.revision, unit: "ชิ้น", base_qty: 1,
            items: [{ sku: "NONEXISTENT-BOM-MATERIAL", qty: 1, unit: "ชิ้น", waste_percentage: 0, is_primary: 1 }] }))).rejects.toThrow("ไม่พบรหัสวัตถุดิบ");
        expect(await reload()).toEqual(final);
    } finally {
        await query("DELETE FROM bom_formulas WHERE bom_id=$1", [bomId]);
        await query("DELETE FROM products WHERE sku=ANY($1::text[])", [skus]);
    }
});

test("BOM edit status keeps earlier saved formulas and does not label new imports as edited", async () => {
    const ids = ["BOM-STATUS-IMPORTED", "BOM-STATUS-SAVED", "BOM-STATUS-INVALID-DATE"];
    const importedAt = "2026-11-01T00:00:00.000Z";
    const savedAt = "2026-11-02T00:00:00.000Z";
    const cells = (timestamp: string) => JSON.stringify(["", "TEST", "", "Imported", "ชิ้น", "1", "", "TRUE", timestamp]);
    try {
        for (const [index, bomId] of ids.entries()) {
            await query(`INSERT INTO bom_formulas(bom_id,fg_sku,fg_name,updated_at,source_cells) VALUES($1,'TEST','Status test',$2::timestamptz,$3::jsonb)`,
                [bomId, index === 1 ? savedAt : importedAt, cells(index === 2 ? "not a timestamp" : importedAt)]);
        }
        const loadStatus = async () => (await listBomFormulasForEditor()).filter(f => ids.includes(f.bom_id));
        const before = await loadStatus();
        expect(before.find(f => f.bom_id === ids[0])?.edited_at).toBeNull();
        expect(before.find(f => f.bom_id === ids[1])?.edited_at).toBe(savedAt);
        expect(before.find(f => f.bom_id === ids[2])?.edited_at).toBeNull();
        const migration = fs.readFileSync(path.join(root, "supabase/migrations/20261114080000_bom_edit_status.sql"), "utf8");
        await mockDb.exec(migration);
        await mockDb.exec(migration);
        expect(await loadStatus()).toEqual(before);
        await query("UPDATE bom_formulas SET edited_at=$2::timestamptz WHERE bom_id=$1", [ids[0], savedAt]);
        expect((await loadStatus()).find(f => f.bom_id === ids[0])?.edited_at).toBe(savedAt);
    } finally {
        await query("DELETE FROM bom_formulas WHERE bom_id=ANY($1::text[])", [ids]);
    }
});

beforeAll(async () => {
    process.env.STORAGE_DRIVER = "postgres";
    process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
    mockDb = new PGlite();
    await mockDb.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE stockify_app;");
    for (const file of fs.readdirSync(path.join(root, "supabase/migrations")).filter(file => file.endsWith(".sql")).sort()) {
        await mockDb.exec(fs.readFileSync(path.join(root, "supabase/migrations", file), "utf8").replace("create extension if not exists pgcrypto;", ""));
    }
    await query("INSERT INTO warehouses(warehouse_id,warehouse_code,warehouse_name) VALUES('wh-1','WH01','โกดัง1')");
    await query("INSERT INTO locations(location_id,warehouse_id,location_code) VALUES('loc-A1','wh-1','A1')");
    await repo.products.create({ sku: "TEST", product_name: "Test product", category: "test", barcode: "TEST", base_unit: "ชิ้น", minimum_stock: 0, description: "" });
}, 30000);
afterAll(async () => {
    await mockDb.close();
    if (oldDriver === undefined)
        delete process.env.STORAGE_DRIVER;
    else
        process.env.STORAGE_DRIVER = oldDriver;
    if (oldUrl === undefined)
        delete process.env.DATABASE_URL;
    else
        process.env.DATABASE_URL = oldUrl;
});
test("all schema migrations are rerunnable and server-only RLS is enabled", async () => {
    await mockDb.exec(fs.readFileSync(path.join(root, "supabase/migrations/20261012000000_complete_stockify_storage.sql"), "utf8"));
    const rows = await query("SELECT relname,relrowsecurity FROM pg_class JOIN pg_namespace n ON n.oid=relnamespace WHERE n.nspname='public' AND relkind='r'");
    expect(rows).toHaveLength(32);
    expect(rows.every(row => row.relrowsecurity)).toBe(true);
    await mockDb.exec("SET ROLE anon;");
    try {
        await expect(mockDb.query("SELECT * FROM production_reports")).rejects.toThrow();
    }
    finally {
        await mockDb.exec("RESET ROLE;");
    }
});

test("TY daily totals include repeated submissions across shelves and count a retry only once", async () => {
    const warehouse = "wh-ref";
    const [item] = await query("select product_id from products where sku='TEST'");
    await query("insert into warehouses(warehouse_id,warehouse_code,warehouse_name) values($1,'REF','Reference')", [warehouse]);
    await query("insert into locations(location_id,warehouse_id,location_code) values('ref-a',$1,'A'),('ref-b',$1,'B')", [warehouse]);
    await withDatabaseTransaction(() => importCountReference(warehouse, "reference.csv", [{ row: 2, code: "TEST", shelf: "", quantity: 6 }]));
    const actor = { id: "ref-staff", username: "Counter", role: "ADMIN" as const, correlationId: randomUUID() };
    const first = { action: "submit" as const, warehouse, product: item.product_id, shelf: "A", quantity: 1, request: randomUUID() };
    await submitCount(first, actor);
    await submitCount(first, actor);
    await submitCount({ ...first, quantity: 2, request: randomUUID() }, actor);
    const last = await submitCount({ ...first, shelf: "B", quantity: 3, request: randomUUID() }, actor);
    expect(last.totals).toEqual({ expected: 6, counted: 6 });
    const day = new Date().toLocaleDateString("sv-SE", {timeZone: "Asia/Bangkok"});
    const report = await dailyComparison(warehouse, day, await countReport(warehouse, day));
    expect(report.entries).toHaveLength(3);
    expect(report.totals).toEqual([expect.objectContaining({ sku: "TEST", expected: 6, counted: 6 })]);
    expect((await dailyComparison(warehouse, "2000-01-01", [])).reference).toBeNull();
});
test("document numbering is durable and unique under concurrent requests", async () => {
    const docs = await Promise.all(Array.from({ length: 12 }, () => repo.documents.create({ document_type: "RECEIVE", document_date: "2026-10-12", reference_no: "", status: "PENDING", note: "", created_by: "test" })));
    expect(new Set(docs.map(doc => doc.document_no)).size).toBe(12);
    expect((await repo.documents.findAll({ page: 1, limit: 100 })).total).toBe(12);
});

test("carton packaging survives creation, unrelated edits, migration replay and clearing without stock changes", async () => {
    expect((await repo.products.findBySku("TEST"))?.units_per_carton).toBeNull();
    const product = await repo.products.create({ sku: "CARTON", product_name: "Carton product", category: "test", barcode: "CARTON", base_unit: "ชิ้น", minimum_stock: 0, description: "", units_per_carton: 12 });
    try {
        await repo.stockSummary.applyChanges([{ productId: product.product_id, warehouseId: "wh-1", locationId: "A1", delta: 30 }]);
        const balancesBefore = await query("SELECT * FROM stock_summary WHERE product_id=$1", [product.product_id]);
        const movementsBefore = await repo.movements.findAll({ product_id: product.product_id });
        expect((await repo.products.findByBarcode("CARTON"))?.units_per_carton).toBe(12);
        await repo.products.update(product.product_id, { units_per_carton: 24 });
        await repo.products.update(product.product_id, { product_name: "Renamed carton product" });
        await mockDb.exec(fs.readFileSync(path.join(root, "supabase/migrations/20261015000000_product_carton_quantity.sql"), "utf8"));
        expect((await repo.products.findById(product.product_id))?.units_per_carton).toBe(24);
        await repo.products.update(product.product_id, { units_per_carton: null });
        expect((await repo.products.findById(product.product_id))?.units_per_carton).toBeNull();
        expect(await query("SELECT * FROM stock_summary WHERE product_id=$1", [product.product_id])).toEqual(balancesBefore);
        expect(await repo.movements.findAll({ product_id: product.product_id })).toEqual(movementsBefore);
    } finally {
        await query("DELETE FROM stock_summary WHERE product_id=$1", [product.product_id]);
        await query("DELETE FROM products WHERE product_id=$1", [product.product_id]);
    }
});

test.each([0, -1])("database rejects invalid carton quantity %s", async units => {
    await expect(query("UPDATE products SET units_per_carton=$1 WHERE sku='TEST'", [units])).rejects.toThrow("products_units_per_carton_positive");
    expect((await repo.products.findBySku("TEST"))?.units_per_carton).toBeNull();
});
test("an insufficient-stock operation rolls back its document and all prior deltas", async () => {
    await repo.stockSummary.applyChanges([{ productId: "TEST", warehouseId: "wh-01", locationId: "A1", delta: 10 }]);
    await expect(withDatabaseTransaction(async () => {
        await repo.documents.create({ document_type: "ISSUE", document_date: "2026-10-12", reference_no: "rollback-test", status: "POSTED", note: "", created_by: "test" });
        await repo.stockSummary.applyChanges([{ productId: "TEST", warehouseId: "wh-1", locationId: "A1", delta: -3 }, { productId: "TEST", warehouseId: "wh-1", locationId: "A1", delta: -8 }]);
    })).rejects.toThrow("สต็อกไม่เพียงพอ");
    expect(await repo.movements.getBalance("prod-TEST", "wh-1", "loc-A1")).toBe(10);
    expect((await query("SELECT * FROM documents WHERE reference_no='rollback-test'")).length).toBe(0);
});
test("zero balances stay zero even when the old ledger has positive movements", async () => {
    const doc = await repo.documents.create({ document_type: "RECEIVE", document_date: "2026-10-12", reference_no: "", status: "POSTED", note: "", created_by: "test" });
    await repo.movements.batchCreate([{ document_id: doc.document_id, product_id: "TEST", warehouse_id: "wh-1", location_id: "A1", qty_change: 10, movement_type: "RECEIVE", idempotency_key: "test-ledger", created_by: "test" }]);
    await repo.stockSummary.applyChanges([{ productId: "TEST", warehouseId: "wh-1", locationId: "A1", delta: -10 }]);
    expect(await repo.movements.getBalance("TEST", "wh-1", "A1")).toBe(0);
    expect(await repo.movements.getWarehouseBalance("TEST", "wh-1")).toBe(0);
});

test("staff submission persists awaiting approval and survives late progress without posting stock", async () => {
    const doc = await repo.documents.create({ document_type: "TRANSFER", document_date: "2026-10-12", reference_no: "submit-persistence", status: "PENDING", note: JSON.stringify({ current_step: 3 }), created_by: "test" });
    const handler = withStorageRequest(async () => Response.json(await submitTransferMove({ repo }, doc.document_id, { fromLocationId: "A1", toLocationId: "B1", userId: "test", userName: "Test staff" })));
    expect((await handler()).status).toBe(200);
    await repo.documents.mutateTransferProgress(doc.document_id, () => ({ note: JSON.stringify({ current_step: 2 }) }));
    const persisted = await repo.documents.findById(doc.document_id);
    expect(persisted?.status).toBe("WAITING_APPROVAL");
    expect(JSON.parse(persisted!.note)).toMatchObject({ current_step: 4, to_location_id: "B1", mover_user_id: "test" });
    expect(JSON.parse(persisted!.note).moved_at).toBeTruthy();
    const resubmitted = await submitTransferMove({ repo }, doc.document_id, { toLocationId: "C1", userId: "test" });
    expect(resubmitted).toEqual(persisted);
    expect(await repo.movements.findByDocumentId(doc.document_id)).toEqual([]);
});
test("production-supplied document IDs are retained for movement foreign keys", async () => {
    const supplied = { document_id: "doc-production-report", document_no: "PRD-20261012-1-R1", created_at: new Date().toISOString(), document_type: "RECEIVE" as const, document_date: "2026-10-12", reference_no: "production", status: "POSTED" as const, note: "", created_by: "test" };
    const doc = await repo.documents.create(supplied);
    expect(doc.document_id).toBe(supplied.document_id);
    await expect(repo.movements.batchCreate([{ document_id: doc.document_id, product_id: "TEST", warehouse_id: "wh-1", location_id: "A1", qty_change: 1, movement_type: "RECEIVE", idempotency_key: "production-test", created_by: "test" }])).resolves.toHaveLength(1);
});
test("users retain password hashes, PINs, and warehouse authorization", async () => {
    const user = await repo.users.create({ full_name: "Test User", email: "test@example.invalid", password_hash: "existing-hash", pin_hash: "existing-pin", role: "WAREHOUSE_STAFF", warehouse_access: '["wh-1"]', active: true });
    const found = await repo.users.findByEmail("TEST@example.invalid");
    expect(found).toMatchObject({ user_id: user.user_id, password_hash: "existing-hash", pin_hash: "existing-pin", warehouse_access: '["wh-1"]' });
    expect((await readSheet("Users", "A2:M"))[0][12]).toBe('["wh-1"]');
    await query("UPDATE users SET source_cells=$2::jsonb WHERE user_id=$1", [user.user_id, JSON.stringify([user.user_id, "existing-hash", "existing-pin"])]);
    expect(await repo.users.findById(user.user_id)).not.toHaveProperty("source_cells");
    expect(await repo.users.findById(user.user_id)).not.toHaveProperty("source_row");
});
test("legacy auxiliary tabs preserve columns and partial updates use PostgreSQL", async () => {
    await appendRows("รายการสินค้ากล่อง_Q", [["Q1", "sku", "name", 1, "extra"]]);
    await updateRow("รายการสินค้ากล่อง_Q", 2, ["Q1", "updated"]);
    expect(await readSheet("รายการสินค้ากล่อง_Q", "A2:E")).toEqual([["Q1", "updated", "name", "1", "extra"]]);
    await repo.stockSummary.applyChanges([{ productId: "TEST", warehouseId: "wh-1", locationId: "A1", delta: 5 }]);
    expect((await readSheet("โกดัง1", "A2:I"))[0][5]).toBe("5");
});
test("a handler that catches errors and returns 4xx cannot commit partial writes", async () => {
    const handler = withStorageRequest(async () => {
        await repo.documents.create({ document_type: "RECEIVE", document_date: "2026-10-12", reference_no: "http-rollback", status: "PENDING", note: "", created_by: "test" });
        return Response.json({ success: false }, { status: 409 });
    });
    expect((await handler()).status).toBe(409);
    expect(await query("SELECT * FROM documents WHERE reference_no='http-rollback'")).toEqual([]);
});
test("idempotency keys cannot silently fall back to memory", async () => {
    const record = { key: "durable-test", operation_type: "RECEIVE", actor_id: "test", payload_hash: "hash", status: "PROCESSING" as const };
    await repo.idempotency.create(record);
    await expect(repo.idempotency.create(record)).rejects.toThrow();
    expect(await repo.idempotency.findByKey(record.key)).toMatchObject(record);
});
test("swallowed nested business errors still force the outer transaction to roll back", async () => {
    const before = await repo.movements.getBalance("TEST", "wh-1", "A1");
    await expect(withDatabaseTransaction(async () => {
        try {
            await repo.stockSummary.applyChanges([{ productId: "TEST", warehouseId: "wh-1", locationId: "A1", delta: -1000 }]);
        }
        catch { /* Legacy approval handlers catch this error. */ }
        await repo.documents.create({ document_type: "RECEIVE", document_date: "2026-10-12", reference_no: "swallowed-error", status: "POSTED", note: "", created_by: "test" });
    })).rejects.toThrow("no changes were committed");
    expect(await repo.movements.getBalance("TEST", "wh-1", "A1")).toBe(before);
    expect(await query("SELECT * FROM documents WHERE reference_no='swallowed-error'")).toEqual([]);
});
test("native production reporting posts stock exactly once and draft deletion retains history", async () => {
    await query("INSERT INTO warehouses(warehouse_id,warehouse_code,warehouse_name) VALUES('wh-2','WH02','โกดัง2')");
    await query("INSERT INTO locations(location_id,warehouse_id,location_code) VALUES('loc-wh2-A1','wh-2','A1')");
    const raw = await repo.products.create({ sku: "PROD-RAW", product_name: "Production raw material", category: "test", barcode: "PROD-RAW", base_unit: "ชิ้น", minimum_stock: 0, description: "" });
    await repo.stockSummary.applyChanges([{ productId: raw.product_id, warehouseId: "wh-2", locationId: "A1", delta: 20 }]);
    await query("UPDATE stock_summary SET opening_quantity=20 WHERE product_id=$1", [raw.product_id]);
    await query("INSERT INTO bom_formulas(bom_id,fg_sku,fg_name,fg_unit) VALUES('BOM-TEST-PROD','TEST','Test product','ชิ้น')");
    const [material] = await query("INSERT INTO bom_formula_items(bom_id,rm_sku,rm_name,rm_unit,rm_wh) VALUES('BOM-TEST-PROD','PROD-RAW','Raw','ชิ้น','wh-2') RETURNING bom_item_id");
    const actor = { id: "test", name: "Test operator", role: "ADMIN" as const };
    const input = { production_date: "2026-10-12", table_no: 1, product_id: "prod-TEST", target_qty: 4, priority: "NORMAL" as const, note: "", location: "A1", bom: { bom_id: "BOM-TEST-PROD" } };
    const [job] = await createJobs(actor, [input]);
    await submitJobs(actor, [job.job_no]);
    await startJob(actor, job.job_no);
    const report = { good_qty: 2, defect_qty: 0, defect_cause: "", note: "", photo_url: "", report_kind: "PARTIAL" as const, close_reason: "", idempotency_key: "production-native-report", receipt_location_id: "loc-wh2-A1", materials: [{ item_id: Number(material.bom_item_id), used_qty: 2, scrap_qty: 0, scrap_cause: "" }] };
    await reportProduction(actor, job.job_no, report);
    expect((await reportProduction(actor, job.job_no, report)).replayed).toBe(true);
    expect(await repo.movements.getBalance("TEST", "wh-2", "A1")).toBe(2);
    const [draft] = await createJobs(actor, [input]);
    await deleteDraft(actor, draft.job_no);
    expect(await getJobDetail(draft.job_no)).toBeNull();
    expect((await query("SELECT * FROM production_history WHERE job_no=$1", [draft.job_no])).length).toBe(2);
});
test("native dashboard uses minimum-stock settings from the typed product repository", async () => {
    await repo.products.update("prod-TEST", { minimum_stock: 100 });
    expect((await repo.dashboard.getStats("wh-1")).low_stock_count).toBe(1);
});
test("new products post durable initial stock while staff additions await approval", async () => {
    await query("INSERT INTO locations(location_id,warehouse_id,location_code) VALUES('loc-14A1','wh-1','14A1')");
    const input = { sku: "NEW-ADMIN", product_name: "New product", category: "test", barcode: "NEW-ADMIN", base_unit: "ชิ้น", minimum_stock: 0, description: "", warehouse_id: "wh-1", initial_quantity: 7 };
    await createProductWithStock(input, { id: "test", name: "Admin", role: "ADMIN" });
    expect(await repo.movements.getBalance("NEW-ADMIN", "wh-1", "14A1")).toBe(7);
    await repo.stockSummary.rebuild();
    expect(await repo.movements.getBalance("NEW-ADMIN", "wh-1", "14A1")).toBe(7);
    const product = await createProductWithStock({ ...input, sku: "NEW-STAFF", barcode: "NEW-STAFF" }, { id: "test", name: "Staff", role: "WAREHOUSE_STAFF" });
    expect((await query("SELECT status,note FROM documents WHERE reference_no=$1", [product.sku]))[0]).toMatchObject({ status: "PENDING" });
    expect(await repo.movements.getWarehouseBalance(product.product_id, "wh-1")).toBe(0);
    const before = (await query("SELECT count(*)::int count FROM documents"))[0].count;
    await createProductWithStock({ ...input, sku: "NEW-ZERO", barcode: "NEW-ZERO", initial_quantity: 0 }, { id: "test", name: "Admin", role: "ADMIN" });
    expect((await query("SELECT count(*)::int count FROM documents"))[0].count).toBe(before);
    expect((await repo.stockSummary.findAll("wh-1")).some(row => row.product_id === "prod-NEW-ZERO" && row.quantity === 0)).toBe(true);
});

test("approval allocates a warehouse-wide transfer across actual shelves and unassigned stock exactly once", async () => {
    await query("INSERT INTO warehouses(warehouse_id,warehouse_code,warehouse_name) VALUES('wh-05','WHTRF','Transfer destination')");
    await query("INSERT INTO locations(location_id,warehouse_id,location_code) VALUES('loc-transfer-dest','wh-05','DEST'),('loc-transfer-source-b','wh-1','B1')");
    const product = await repo.products.create({ sku: "TRANSFER-MULTI", barcode: "TRANSFER-MULTI", product_name: "Transfer test", category: "test", base_unit: "ชิ้น", minimum_stock: 0, description: "" });
    await repo.stockSummary.applyChanges([
        { productId: product.product_id, warehouseId: "wh-1", locationId: "A1", delta: 3 },
        { productId: product.product_id, warehouseId: "wh-1", locationId: "B1", delta: 2 },
        { productId: product.product_id, warehouseId: "wh-1", locationId: "", delta: 1 },
    ]);
    const create = (qty: number) => repo.documents.create({ document_type: "TRANSFER", document_date: "2026-10-13", reference_no: "multi-location", status: "WAITING_APPROVAL", created_by: "test", note: JSON.stringify({ product_id: product.product_id, from_warehouse_id: "wh-1", to_warehouse_id: "wh-05", from_location_id: "A1, B1", to_location_id: "DEST", qty }) });
    const insufficient = await create(7);
    const approve = (id: string) => withStorageRequest(async () => Response.json(await completeTransfer({ repo }, id, "DEST", "A1, B1", "test", "ADMIN")))();
    expect((await approve(insufficient.document_id)).status).toBe(503);
    expect(await repo.movements.findByDocumentId(insufficient.document_id)).toEqual([]);
    expect((await repo.documents.findById(insufficient.document_id))?.status).toBe("WAITING_APPROVAL");
    const doc = await create(6);
    expect((await approve(doc.document_id)).status).toBe(200);
    expect((await repo.documents.findById(doc.document_id))?.status).toBe("COMPLETED");
    const movements = await repo.movements.findByDocumentId(doc.document_id);
    expect(movements.filter(m => m.movement_type === "TRANSFER_OUT").map(m => [m.location_id, m.qty_change])).toEqual([["loc-A1", -3], ["loc-transfer-source-b", -2], ["loc-wh-1-unassigned", -1]]);
    expect(await repo.movements.getWarehouseBalance(product.product_id, "wh-1")).toBe(0);
    expect(await repo.movements.getBalance(product.product_id, "wh-05", "DEST")).toBe(6);
    expect((await approve(doc.document_id)).status).toBe(200);
    expect(await repo.movements.findByDocumentId(doc.document_id)).toEqual(movements);
});

test("warehouse five receipts and issues use the selected room and floor", async () => {
    await query("INSERT INTO warehouses(warehouse_id,warehouse_code,warehouse_name) VALUES('wh-05','WHTRF','Transfer destination') ON CONFLICT (warehouse_id) DO NOTHING");
    const room = "ห้อง 4 ชั้น 1";
    const otherFloor = "ห้อง 4 ชั้น 2";
    const rooms = await repo.locations.findAll("wh-05");
    expect(rooms.filter(location => /^ห้อง [1-7] ชั้น [12]$/.test(location.location_code))).toHaveLength(14);
    await query("INSERT INTO locations(location_id,warehouse_id,location_code) VALUES('loc-k5-room4-old','wh-05','5D12-2A')");
    const p = await repo.products.create({ sku: "ROOM-PICK", barcode: "ROOM-PICK", product_name: "Room pick", category: "test", base_unit: "ชิ้น", minimum_stock: 0, description: "" });
    const stock = repo.stockSummary;
    await stock.applyChanges([
        { productId: p.product_id, warehouseId: "wh-05", locationId: room, delta: 2 },
        { productId: p.product_id, warehouseId: "wh-05", locationId: otherFloor, delta: 10 },
        { productId: p.product_id, warehouseId: "wh-05", locationId: "5D12-2A", delta: 3 },
        { productId: p.product_id, warehouseId: "wh-05", locationId: "", delta: 1 },
    ]);
    await expect(stock.allocateTransferSources!(p.product_id, "wh-05", 7, room)).rejects.toThrow(room);
    const doc = await repo.documents.create({ document_type: "TRANSFER", document_date: "2026-12-08", reference_no: "room-pick", status: "PENDING", created_by: "test",
        note: JSON.stringify({ product_id: p.product_id, from_warehouse_id: "wh-05", to_warehouse_id: "wh-1", qty: 6 }) });
    await submitTransferMove({ repo }, doc.document_id, { fromLocationId: room, toLocationId: "A1", userId: "test", userRole: "ADMIN" });
    await withDatabaseTransaction(() => completeTransfer({ repo }, doc.document_id, "A1", room, "test", "ADMIN"));
    expect(await repo.movements.getBalance(p.product_id, "wh-05", room)).toBe(0);
    expect(await repo.movements.getBalance(p.product_id, "wh-05", otherFloor)).toBe(10);
    expect(await repo.movements.getBalance(p.product_id, "wh-1", "A1")).toBe(6);
    const incoming = await repo.documents.create({ document_type: "TRANSFER", document_date: "2026-12-08", reference_no: "room-receipt", status: "PENDING", created_by: "test",
        note: JSON.stringify({ product_id: p.product_id, from_warehouse_id: "wh-1", to_warehouse_id: "wh-05", qty: 2 }) });
    await submitTransferMove({ repo }, incoming.document_id, { fromLocationId: "A1", toLocationId: room, userId: "test", userRole: "ADMIN" });
    await withDatabaseTransaction(() => completeTransfer({ repo }, incoming.document_id, room, "A1", "test", "ADMIN"));
    expect(await repo.movements.getBalance(p.product_id, "wh-05", room)).toBe(2);
});

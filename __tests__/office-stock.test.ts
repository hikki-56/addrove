import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { QueryResultRow } from "pg";
import { PostgresStockRepository } from "@/server/repositories/postgres/stock.repository";
import { query } from "@/server/repositories/postgres/database";
import { getOfficeDestinations, getOfficeHistory, getOfficeProducts, getOfficeSetup, transferToOffice } from "@/server/services/office.service";
import { findOfficeLocation, hasOfficeBarcode, matchesOfficeSearch } from "@/lib/office";
import { detectWarehouseCode, detectWarehouseFromLocation } from "@/lib/warehouse-utils";
import { cutOfficeStock, OfficeStockCutSchema } from "@/server/services/office-stock-cut.service";
import { canAddOfficeStock, scanOfficeStock } from "@/server/services/office-scan.service";
import { withStorageTransaction } from "@/server/storage-transaction";
import type { Actor } from "@/server/security";
import { parseOfficeInvoiceReport } from "@/lib/office-invoice-report";
import {
  buildOfficeInvoiceCutPreview,
  importOfficeInvoiceCuts,
  OfficeCutBlockedError,
} from "@/server/services/office-stock-cut-import.service";

let mockDb: PGlite;
let mockConnectionTail = Promise.resolve();
jest.mock("pg", () => {
  const actual = jest.requireActual<typeof import("pg")>("pg");
  const execute = async (sql: string, values?: unknown[]) => {
    const result = await mockDb.query<QueryResultRow>(sql, values);
    return { rows: result.rows.map((row) => Object.fromEntries(result.fields.map((field) => {
      const value = row[field.name];
      return [field.name, value instanceof Date ? value.toISOString() : typeof value === "string" ? actual.types.getTypeParser(field.dataTypeID)(value) : value];
    }))) };
  };
  return { ...actual, Pool: class {
    query = execute;
    on() { return this; }
    async connect() {
      const previous = mockConnectionTail;
      let release!: () => void;
      mockConnectionTail = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      return { query: execute, release };
    }
  } };
});

const repo = new PostgresStockRepository();
const actor = { id: "office-test-admin", name: "ผู้ทดสอบ", role: "ADMIN" };
const oldDriver = process.env.STORAGE_DRIVER;
const oldUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = "postgresql://test:test@localhost/office-test";
  mockDb = new PGlite();
  await mockDb.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE stockify_app;");
  const migrations = path.join(__dirname, "../supabase/migrations");
  for (const file of fs.readdirSync(migrations).filter((file) => file.endsWith(".sql")).sort()) {
    await mockDb.exec(fs.readFileSync(path.join(migrations, file), "utf8").replace("create extension if not exists pgcrypto;", ""));
  }
  await query("INSERT INTO warehouses(warehouse_id,warehouse_code,warehouse_name) VALUES('wh-1','WH01','โกดัง 1'),('wh-2','WH02','โกดัง 2'),('wh-6','WH06','สำนักงานใหญ่')");
  await query("INSERT INTO locations(location_id,warehouse_id,location_code) VALUES('loc-A','wh-1','A1'),('loc-B','wh-1','A2'),('office-A','wh-6','OF-A-01'),('other-A','wh-2','OTHER')");
  await query("INSERT INTO locations(location_id,warehouse_id,location_code,active) VALUES('office-inactive','wh-6','OF-CLOSED',false)");
  await query("INSERT INTO products(product_id,sku,barcode,product_name,base_unit) VALUES('p13','KT-101','8851234510103','ก๊อกอ่างล้างจาน','ชิ้น'),('p8','SHORT','12345678','บาร์โค้ดสั้น','ชิ้น'),('pAlpha','ALPHA','A851234510103','ตัวอักษร','ชิ้น')");
}, 60000);

beforeEach(async () => {
  await query("DELETE FROM stock_movements");
  await query("DELETE FROM stock_summary");
  await query("DELETE FROM locations WHERE location_id='office-B'");
  await query("DELETE FROM documents");
  await query("DELETE FROM idempotency_records");
  await query("DELETE FROM operation_journal");
  await query("INSERT INTO stock_summary(product_id,warehouse_id,location_id,quantity) VALUES('p13','wh-1','loc-A',10),('p13','wh-1','loc-B',15),('p13','wh-6','office-A',2),('p8','wh-1','loc-A',100),('p8','wh-6','office-A',20),('pAlpha','wh-6','office-A',30)");
});

afterAll(async () => {
  await mockDb?.close();
  if (oldDriver === undefined) delete process.env.STORAGE_DRIVER; else process.env.STORAGE_DRIVER = oldDriver;
  if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl;
});

const input = (key: string, quantity = 12, location_code = "OF-A-01") => ({ from_warehouse_id: "wh-1", idempotency_key: key, lines: [{ product_id: "p13", quantity, location_code }] });

const cutActor = { id: actor.id, username: actor.name, role: "ADMIN" as const, correlationId: "cut-test" };
const cutInput = { idempotency_key: "0c9229ed-c527-4803-8de1-726130338d7f", note: "ใช้ในสำนักงาน", lines: [{ product_id: "p13", quantity: 4 }, { product_id: "p13b", quantity: 1.5 }] };

test("office cut posts one issue across products and shelves and replays after a sellout", async () => {
  await query("INSERT INTO products(product_id,sku,barcode,product_name,base_unit) VALUES('p13b','B-2','0123456789012','สินค้าที่สอง','เมตร')");
  await query("INSERT INTO locations(location_id,warehouse_id,location_code) VALUES('office-B','wh-6','OF-B-01')");
  await query("INSERT INTO stock_summary(product_id,warehouse_id,location_id,quantity) VALUES('p13','wh-6','office-B',2),('p13b','wh-6','office-A',2)");
  const doc = await cutOfficeStock(repo, "wh-6", cutInput, cutActor);
  expect(doc).toMatchObject({ document_type: "ISSUE", note: cutInput.note, status: "POSTED" });
  expect(await repo.movements.findByDocumentId(doc.document_id)).toHaveLength(3);
  expect((await cutOfficeStock(repo, "wh-6", cutInput, cutActor)).document_id).toBe(doc.document_id);
  expect(await repo.movements.getWarehouseBalance("p13", "wh-6")).toBe(0);
  expect(await repo.movements.getWarehouseBalance("p13b", "wh-6")).toBe(0.5);
  expect(await repo.movements.getWarehouseBalance("p13", "wh-1")).toBe(25);
});

test("office cut rejects ineligible items and overdraws before recording any lines", async () => {
  for (const product_id of ["p8", "pAlpha", "p13"]) {
    const lines = [{ product_id: "p13", quantity: 1 }, { product_id, quantity: 2 }];
    await expect(cutOfficeStock(repo, "wh-6", { ...cutInput, lines }, cutActor)).rejects.toThrow();
  }
  expect(await repo.movements.getWarehouseBalance("p13", "wh-6")).toBe(2);
  expect(await repo.documents.findAll()).toMatchObject({ total: 0 });
  expect(OfficeStockCutSchema.safeParse({ ...cutInput, warehouse_id: "wh-1" }).success).toBe(false);
});

test("office catalog only includes numeric 13-digit barcodes and is scoped to office stock", async () => {
  const setup = await getOfficeSetup(repo);
  expect(setup.office?.warehouse_id).toBe("wh-6");
  expect(setup.warehouses.map((w) => w.warehouse_id)).toEqual(["wh-1", "wh-2"]);
  expect(setup.locations.map((l) => l.location_code)).toEqual(["OF-A-01"]);
  const products = await getOfficeProducts(repo, "wh-6");
  expect(products).toHaveLength(1);
  expect(products[0]).toMatchObject({ product_id: "p13", quantity: 2, location_code: "OF-A-01", barcode: "8851234510103" });
  for (const search of ["kt-101", "อ่าง", "8851234510103", "0103"]) expect(matchesOfficeSearch(products[0], search)).toBe(true);
  expect(matchesOfficeSearch(products[0], "1234-no-match")).toBe(false);
  expect(matchesOfficeSearch(products[0], "1234")).toBe(false);
  expect(hasOfficeBarcode("12345678")).toBe(false);
  expect(hasOfficeBarcode("A851234510103")).toBe(false);
  expect((await getOfficeProducts(repo, "wh-1", true))[0].quantity).toBe(25);
});

test("concurrent scans by authorized office staff create one opening unit and preserve other warehouses", async () => {
  const staff: Actor = { id: "staff", username: "staff", role: "STAFF", warehouseAccess: '["wh-6"]', correlationId: "office-scan" };
  expect(canAddOfficeStock(staff, "wh-6")).toBe(true);
  expect(canAddOfficeStock({ ...staff, role: "VIEWER" }, "wh-6")).toBe(false);
  expect(canAddOfficeStock({ ...staff, warehouseAccess: '["wh-1"]' }, "wh-6")).toBe(false);
  await query("DELETE FROM stock_summary WHERE warehouse_id='wh-6' AND product_id='p8'");
  const scan = (key: string) => withStorageTransaction(() =>
    scanOfficeStock(repo, "wh-6", staff, { barcode: "12345678", idempotency_key: key }));
  const [first, second] = await Promise.all([scan("first-device"), scan("second-device")]);
  expect(first).toMatchObject({ status: "added", positions: [{ product_id: "p8", quantity: 1 }] });
  expect(second.status).toBe("exists");
  expect((await scan("first-device")).status).toBe("exists");
  expect(await repo.movements.getWarehouseBalance("p8", "wh-1")).toBe(100);
  expect((await repo.documents.findAll()).total).toBe(1);
});

test("confirm immediately transfers from multiple source shelves to the chosen office location", async () => {
  const doc = await transferToOffice(repo, input("office-direct-transfer"), actor);
  expect(doc.status).toBe("COMPLETED");
  expect(await repo.movements.getWarehouseBalance("p13", "wh-1")).toBe(13);
  expect(await repo.movements.getBalance("p13", "wh-6", "office-A")).toBe(14);
  const movements = await repo.movements.findByDocumentId(doc.document_id);
  expect(movements.reduce((sum, movement) => sum + movement.qty_change, 0)).toBe(0);
  expect(movements.filter((m) => m.movement_type === "TRANSFER_OUT")).toHaveLength(2);
  expect(await getOfficeHistory(repo)).toEqual([expect.objectContaining({ product_id: "p13", quantity: 12, location_code: "OF-A-01", created_by_name: "ผู้ทดสอบ" })]);
});

test("the OFFICE label resolves exactly one active HQ destination and repeated transfers reuse it", async () => {
  expect(detectWarehouseFromLocation(" office ")).toBe("wh-06");
  expect(detectWarehouseCode("OFFICE")).toBeNull();
  expect(detectWarehouseFromLocation("OFFICE-2")).toBeNull();
  await transferToOffice(repo, input("office-point-first", 1, " office "), actor);
  await transferToOffice(repo, input("office-point-second", 2, "OFFICE"), actor);
  const { locations } = await getOfficeSetup(repo);
  const matches = locations.filter(l => l.location_code === "OFFICE");
  expect(matches).toHaveLength(1);
  const [point] = matches;
  expect(point).toMatchObject({ warehouse_id: "wh-6", location_name: "ออฟฟิศ", active: true });
  expect(await repo.movements.getBalance("p13", "wh-6", point.location_id)).toBe(3);
  const destinations = await getOfficeDestinations("wh-6", locations);
  expect(destinations).toEqual([{ planned_location_id: null, location_id: point.location_id, location_code: "OFFICE" }]);
  expect(findOfficeLocation(destinations, " office\r\n")).toEqual(destinations[0]);
  expect(findOfficeLocation(destinations, "OFF")).toBeUndefined();
  expect(findOfficeLocation(destinations, "8851234510103")).toBeUndefined();
  expect(await getOfficeDestinations("wh-6", [{ ...point, active: false }])).toEqual([]);
  expect(await getOfficeDestinations("wh-6", [{ ...point, warehouse_id: "wh-1" }])).toEqual([]);
});

test("manual new location is created and receives stock immediately; retries have only one effect", async () => {
  const request = input("office-new-location", 3, "of-new-01");
  const doc = await transferToOffice(repo, request, actor);
  expect((await transferToOffice(repo, request, actor)).document_id).toBe(doc.document_id);
  expect(await repo.movements.getWarehouseBalance("p13", "wh-1")).toBe(22);
  const locations = (await repo.locations.findAll("wh-6")).filter((l) => l.location_code === "OF-NEW-01");
  expect(locations).toHaveLength(1);
  expect(await repo.movements.getBalance("p13", "wh-6", locations[0].location_id)).toBe(3);
  await expect(transferToOffice(repo, { ...request, lines: [{ ...request.lines[0], quantity: 4 }] }, actor)).rejects.toThrow();
  expect(await repo.movements.getWarehouseBalance("p13", "wh-1")).toBe(22);
});

test("repeated SKUs across different destinations cannot exceed the source balance", async () => {
  await expect(transferToOffice(repo, { ...input("office-oversold-batch"), lines: [
    { product_id: "p13", quantity: 20, location_code: "OF-A-01" },
    { product_id: "p13", quantity: 6, location_code: "OF-NEVER-CREATED" },
  ] }, actor)).rejects.toThrow(/ไม่เพียงพอ/);
  expect(await repo.movements.getWarehouseBalance("p13", "wh-1")).toBe(25);
  expect(await repo.documents.findAll()).toMatchObject({ total: 0 });
  expect((await repo.locations.findAll("wh-6")).some((l) => l.location_code === "OF-NEVER-CREATED")).toBe(false);
});

test("server rejects non-13-digit barcodes, inactive locations and office as the source", async () => {
  await expect(transferToOffice(repo, { ...input("office-invalid-barcode"), lines: [{ product_id: "p8", quantity: 1, location_code: "OF-A-01" }] }, actor)).rejects.toThrow(/13 หลัก/);
  await expect(transferToOffice(repo, input("office-inactive-location", 1, "OF-CLOSED"), actor)).rejects.toThrow(/ปิดใช้งาน/);
  await expect(transferToOffice(repo, { ...input("office-same-warehouse"), from_warehouse_id: "wh-6" }, actor)).rejects.toThrow();
  expect(await repo.movements.getWarehouseBalance("p13", "wh-1")).toBe(25);
});

test("a later write failure rolls back source, destination, movements, document and new location", async () => {
  const add = jest.spyOn(repo.warehouseSync, "syncAdd").mockRejectedValueOnce(new Error("simulated storage failure"));
  await expect(transferToOffice(repo, input("office-rollback-batch", 5, "OF-ROLLBACK"), actor)).rejects.toThrow("simulated storage failure");
  add.mockRestore();
  expect(await repo.movements.getWarehouseBalance("p13", "wh-1")).toBe(25);
  expect(await repo.movements.getBalance("p13", "wh-6", "office-A")).toBe(2);
  expect(await repo.documents.findAll()).toMatchObject({ total: 0 });
  expect((await query("SELECT count(*)::integer AS total FROM stock_movements"))[0].total).toBe(0);
  expect((await repo.locations.findAll("wh-6")).some((l) => l.location_code === "OF-ROLLBACK")).toBe(false);
});

function invoiceCsv(invoices: Array<{ no: string; customer?: string; salesperson?: string; lines: Array<[string, string, number, string]> }>): Buffer {
  const rows: string[][] = [
    ["", "รายงานใบกำกับสินค้า เรียงตามวันที่"],
    ["", "วันที่", "", "เลขที่", "ลูกค้า", "พนักงานขาย", "V", "", "", "ส่วนลด", "", "มูลค่าสินค้า", "VAT.", "รวมทั้งสิ้น", "ครบกำหนด", "ใบสั่งขาย", "เก็บเงิน"],
    ["", "", "", "", "", "", "", "รายละเอียด", "", "จำนวน", "", "ราคาต่อหน่วย", "ส่วนลด", "จำนวนเงิน"],
  ];
  for (const invoice of invoices) {
    const header = Array(17).fill("");
    header[1] = "26/11/2569";
    header[3] = invoice.no;
    header[4] = invoice.customer ?? "ร้านทดสอบ";
    header[5] = invoice.salesperson ?? "B-01";
    rows.push(header);
    invoice.lines.forEach((line, index) => {
      const row = Array(17).fill("");
      row[6] = String(index + 1);
      row[7] = line[0];
      row[8] = line[1];
      row[9] = line[2].toFixed(2);
      row[10] = line[3];
      rows.push(row);
    });
    rows.push([]);
  }
  return Buffer.from(rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n"), "utf8");
}

test("file import posts one ISSUE per invoice, allows non-13-digit SKUs, and does not double-cut", async () => {
  const file = invoiceCsv([
    { no: "AM0001", customer: "ร้านเอ", salesperson: "B-09", lines: [
      ["P13", "ก๊อกอ่างล้างจาน", 1, "ชิ้น"],
      ["SHORT", "บาร์โค้ดสั้น", 2, "ชิ้น"],
      ["SHORT", "บาร์โค้ดสั้นแถม", 1, "ชิ้น"],
      ["ขส", "ค่าขนส่ง IT 0001", 1, "ครั้ง"],
    ] },
  ]);
  expect(parseOfficeInvoiceReport(file, "t.csv").invoices[0].lines).toEqual([
    expect.objectContaining({ code: "P13", qty: 1 }),
    expect.objectContaining({ code: "SHORT", qty: 3 }),
  ]);
  const preview = await buildOfficeInvoiceCutPreview(repo, "wh-6", file, "t.csv");
  expect(preview).toMatchObject({ blocked: false, pending_count: 1, blocker_count: 0 });
  const first = await importOfficeInvoiceCuts(repo, "wh-6", file, "t.csv", cutActor);
  expect(first.documents).toHaveLength(1);
  expect(first.documents[0]).toMatchObject({ document_type: "ISSUE", reference_no: "AM0001", status: "POSTED" });
  expect(JSON.parse(first.documents[0].note)).toMatchObject({
    kind: "office_stock_cut",
    customer: "ร้านเอ",
    invoice_no: "AM0001",
    salesperson: "B-09",
    source_file: "t.csv",
  });
  expect(await repo.movements.getWarehouseBalance("p13", "wh-6")).toBe(1);
  expect(await repo.movements.getWarehouseBalance("p8", "wh-6")).toBe(17);
  const second = await importOfficeInvoiceCuts(repo, "wh-6", file, "t.csv", cutActor);
  expect(second.preview.already_cut_count).toBe(1);
  expect(second.preview.pending_count).toBe(0);
  expect(second.documents).toHaveLength(0);
  expect((await repo.documents.findAll()).total).toBe(1);
  expect(await repo.movements.getWarehouseBalance("p13", "wh-6")).toBe(1);
  expect(await repo.movements.getWarehouseBalance("p8", "wh-6")).toBe(17);
});

test("file import blocks the whole file and writes nothing when any line cannot be cut", async () => {
  const unmatched = invoiceCsv([
    { no: "AM-OK", lines: [["P13", "ก๊อกอ่างล้างจาน", 1, "ชิ้น"]] },
    { no: "AM-BAD", lines: [["MISSING", "ไม่มีในระบบ", 1, "ชิ้น"]] },
  ]);
  await expect(importOfficeInvoiceCuts(repo, "wh-6", unmatched, "blocked.csv", cutActor)).rejects.toBeInstanceOf(OfficeCutBlockedError);
  expect(await repo.movements.getWarehouseBalance("p13", "wh-6")).toBe(2);
  expect((await repo.documents.findAll()).total).toBe(0);

  const short = invoiceCsv([{ no: "AM-SHORT", lines: [["P13", "ก๊อกอ่างล้างจาน", 10, "ชิ้น"]] }]);
  const shortPreview = await buildOfficeInvoiceCutPreview(repo, "wh-6", short, "short.csv");
  expect(shortPreview).toMatchObject({ blocked: true, blocker_count: 1 });
  expect(shortPreview.invoices[0].lines[0].status).toBe("insufficient");

  const unit = invoiceCsv([{ no: "AM-UNIT", lines: [["P13", "ก๊อกอ่างล้างจาน", 1, "ชุด"]] }]);
  expect((await buildOfficeInvoiceCutPreview(repo, "wh-6", unit, "unit.csv")).invoices[0].lines[0].status).toBe("unit_mismatch");
});

import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import {
  decodeOfficeReportText,
  parseOfficeInvoiceReport,
} from "@/lib/office-invoice-report";
import { matchOfficeInvoiceProduct } from "@/lib/office-invoice-match";
import { officeInvoiceDocumentDate } from "@/server/services/office-stock-cut-import.service";
import type { Product } from "@/types/models";

const fixture = path.join(__dirname, "fixtures/office-invoice-report.csv");

function product(overrides: Partial<Product> & Pick<Product, "sku" | "barcode" | "product_name" | "base_unit">): Product {
  return {
    product_id: overrides.product_id || `prod-${overrides.sku}`,
    sku: overrides.sku,
    barcode: overrides.barcode,
    product_name: overrides.product_name,
    category: "ทั่วไป",
    base_unit: overrides.base_unit,
    minimum_stock: 0,
    description: "",
    active: true,
    created_at: "",
    updated_at: "",
    ...overrides,
  };
}

describe("parseOfficeInvoiceReport", () => {
  const buffer = fs.readFileSync(fixture);
  const parsed = parseOfficeInvoiceReport(buffer, "office-invoice-report.csv");

  test("decodes Windows-874 Thai text", () => {
    const text = decodeOfficeReportText(buffer);
    expect(text).toContain("บริษัท บอสส์ เอ.เค.มาร์เก็ตติ้ง จำกัด");
    expect(text).toContain("รายงานใบกำกับสินค้า");
  });

  test("parses the daily invoice report from the real file", () => {
    expect(parsed.invoices).toHaveLength(96);
    expect(parsed.skipped.some((row) => row.reason === "empty" && row.invoice_no === "IT6911647")).toBe(true);
    expect(parsed.skipped.some((row) => row.reason === "freight" && row.code === "ขส")).toBe(true);
    expect(parsed.invoices.some((invoice) => invoice.invoice_no === "IT6911647" || invoice.invoice_no === "IV9112577")).toBe(false);
    expect(new Set(parsed.invoices.flatMap((invoice) => invoice.lines.map((line) => line.code))).size).toBe(251);
  });

  test("keeps recipient and merges free lines on the same SKU", () => {
    const first = parsed.invoices.find((invoice) => invoice.invoice_no === "AM6911272");
    expect(first).toMatchObject({
      date: "26/11/2569",
      customer: "ปัตตานีเจริญสถาปัตย์ (4)",
      salesperson: "B-17",
    });
    expect(first?.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "A022", qty: 16, unit: "ชุด", desc: expect.stringContaining("ชุดชำระ") }),
      expect.objectContaining({ code: "AZ5", qty: 3, unit: "ตัว" }),
      expect.objectContaining({ code: "AS021", qty: 7, unit: "ชุด" }),
    ]));
    const glue = parsed.invoices.find((invoice) => invoice.invoice_no === "AM6911273");
    expect(glue).toMatchObject({
      customer: "ปิยะภัณฑ์ฮอด จำกัด (44)",
      lines: [expect.objectContaining({ code: "กว-07", qty: 100, unit: "ขวด" })],
    });
  });

  test("parses the same report layout from an xlsx workbook", () => {
    const rows = [
      ["", "รายงานใบกำกับสินค้า เรียงตามวันที่"],
      ["", "วันที่", "", "เลขที่", "ลูกค้า", "พนักงานขาย", "V", "", "", "ส่วนลด", "", "มูลค่าสินค้า", "VAT.", "รวมทั้งสิ้น", "ครบกำหนด", "ใบสั่งขาย", "เก็บเงิน"],
      ["", "", "", "", "", "", "", "รายละเอียด", "", "จำนวน", "", "ราคาต่อหน่วย", "ส่วนลด", "จำนวนเงิน"],
      ["", "26/11/2569", "", "AM0001", "ร้านเอ", "B-01", "1", "", "", "", "", "100", "0", "100", "26/11/2569", "", "N"],
      ["", "", "", "", "", "", "1", "A022", "1722 ชุดชำระ A-022WH สีขาว", "16.00", "ชุด", "136.00", "", "2176.00"],
      ["", "", "", "", "", "", "2", "A022", "1722 ชุดชำระ A-022WH สีขาว", "1.00", "ชุด", "", "", ""],
      [],
      ["", "26/11/2569", "", "AM0002", "ร้านบี", "B-02", "0", "", "", "", "", "0", "0", "0", "26/11/2569", "", "N"],
      ["", "", "", "", "", "", "1", "ขส", "ค่าขนส่ง IT 0001", "1.00", "ครั้ง", "", "", ""],
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "Report");
    const xlsx = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const fromXlsx = parseOfficeInvoiceReport(Buffer.from(xlsx), "report.xlsx");
    expect(fromXlsx.invoices).toEqual([
      expect.objectContaining({
        invoice_no: "AM0001",
        customer: "ร้านเอ",
        salesperson: "B-01",
        lines: [expect.objectContaining({ code: "A022", qty: 17, unit: "ชุด" })],
      }),
    ]);
    expect(fromXlsx.skipped.some((row) => row.reason === "freight" && row.invoice_no === "AM0002")).toBe(true);
  });
});

describe("matchOfficeInvoiceProduct", () => {
  const catalog = [
    product({ sku: "AP031", barcode: "8854911010601", product_name: "0601#AP-031 ชุดฝักบัวอาบน้ำ เทา", base_unit: "ชุด" }),
    product({ sku: "AP03-1", barcode: "8854911007359", product_name: "7359#AP-03-1 อะไหล่", base_unit: "อัน" }),
    product({ sku: "KJ35M", barcode: "8854911000350", product_name: "0350#KJ35MM S กุญแจระบบลูกปืน 35 mm.", base_unit: "ชุด" }),
    product({ sku: "KJ40L2", barcode: "8854911001050", product_name: "1050#KJ40MM L(2) กุญแจคีย์ไลค์ 40 mml.2ตัวชุด", base_unit: "ชุด" }),
    product({ sku: "P1050", barcode: "P1050", product_name: "K#อ่างซิงค์ P-1050", base_unit: "ใบ" }),
    product({ sku: "ถม-02", barcode: "8854911012377", product_name: "2377 #ถุงมือยาง สีส้ม", base_unit: "คู่" }),
  ];

  test("prefers exact SKU when normalized keys collide", () => {
    const match = matchOfficeInvoiceProduct("AP031", "0601#AP-031 ชุดฝักบัวอาบน้ำ เทา", "ชุด", catalog);
    expect(match).toMatchObject({ status: "ok", product: expect.objectContaining({ sku: "AP031" }) });
  });

  test("maps Express KBL/KBK codes by unique 4-digit item number", () => {
    const key = matchOfficeInvoiceProduct("KBL-35S", "0350# KBL-35S กุญแจระบบลูกปืน 35 mm.", "ชุด", catalog);
    expect(key).toMatchObject({ status: "ok", product: expect.objectContaining({ sku: "KJ35M" }) });
    const unique1050 = matchOfficeInvoiceProduct("KBK-40L2", "1050# KBK-40L(2)กุญแจคีย์ไลค์ 40 mml.2ตัวชุด", "ชุด", catalog);
    expect(unique1050).toMatchObject({ status: "ok", product: expect.objectContaining({ sku: "KJ40L2" }) });
  });

  test("flags unit mismatches and unmatched catalog rows", () => {
    expect(matchOfficeInvoiceProduct("ถม-02", "2377 #ถุงมือยาง สีส้ม 81/2\"", "โหล", catalog).status).toBe("unit_mismatch");
    expect(matchOfficeInvoiceProduct("ST-AM01", "ชุดชั้นโชว์A'mazon 1 ชุด", "ชุด", catalog).status).toBe("unmatched");
  });
});

test("converts Buddhist invoice dates for stock documents", () => {
  expect(officeInvoiceDocumentDate("26/11/2569")).toBe("2026-11-26");
});

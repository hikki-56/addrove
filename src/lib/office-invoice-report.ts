import * as XLSX from "xlsx";

export type OfficeInvoiceSkippedReason = "freight" | "cancelled" | "empty";

export interface OfficeInvoiceSkipped {
  reason: OfficeInvoiceSkippedReason;
  invoice_no?: string;
  code?: string;
  desc?: string;
}

export interface ParsedOfficeInvoiceLine {
  code: string;
  desc: string;
  qty: number;
  unit: string;
}

export interface ParsedOfficeInvoice {
  invoice_no: string;
  date: string;
  customer: string;
  salesperson: string;
  so: string;
  lines: ParsedOfficeInvoiceLine[];
}

export interface OfficeInvoiceParseResult {
  invoices: ParsedOfficeInvoice[];
  skipped: OfficeInvoiceSkipped[];
}

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;
const LINE_NO_RE = /^\d+$/;

export function decodeOfficeReportText(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return normalizeSpaces(buffer.subarray(3).toString("utf8"));
  }
  const utf8 = buffer.toString("utf8");
  if (Buffer.from(utf8, "utf8").equals(buffer)) {
    return normalizeSpaces(utf8);
  }
  return normalizeSpaces(new TextDecoder("windows-874").decode(buffer));
}

function normalizeSpaces(text: string): string {
  return text.replace(/\u00a0/g, " ");
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        const next = text[i + 1];
        if (next === '"') {
          field += '"';
          i++;
        } else if (next === "," || next === "\n" || next === "\r" || next === undefined) {
          inQuotes = false;
        } else {
          // Express reports often leave inch marks unescaped, e.g. 16" Amazon
          field += '"';
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\r") continue;
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    field += ch;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function rowsFromWorkbook(buffer: Buffer): string[][] {
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false, raw: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
    header: 1,
    blankrows: true,
    defval: "",
    raw: false,
  });
  return rows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? "").trim()) : []));
}

function isXlsx(buffer: Buffer, fileName: string): boolean {
  const name = fileName.toLowerCase();
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) return true;
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
}

function cell(row: string[], index: number): string {
  return (row[index] ?? "").trim();
}

function parseQty(value: string): number | null {
  const qty = Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(qty) ? qty : null;
}

function isFreight(code: string, desc: string, unit: string): boolean {
  return code === "ขส" || desc.includes("ค่าขนส่ง") || unit === "ครั้ง";
}

function isCancelled(date: string, invoiceNo: string, customer: string): boolean {
  return date.startsWith("*") || invoiceNo.startsWith("*") || customer.startsWith("*");
}

function isFooter(row: string[]): boolean {
  const joined = row.join(" ");
  return (
    joined.includes("---------------") ||
    joined.includes("===============") ||
    (joined.includes("รวมทั้งสิ้น") && joined.includes("ใบ")) ||
    joined.includes("หมายเหตุ") ||
    joined.includes("จบรายงาน") ||
    joined.includes(">>>>")
  );
}

function mergeLines(lines: ParsedOfficeInvoiceLine[]): ParsedOfficeInvoiceLine[] {
  const merged = new Map<string, ParsedOfficeInvoiceLine>();
  const order: string[] = [];
  for (const line of lines) {
    const existing = merged.get(line.code);
    if (existing) {
      existing.qty = Math.round((existing.qty + line.qty) * 1000) / 1000;
      continue;
    }
    merged.set(line.code, { ...line });
    order.push(line.code);
  }
  return order.map((code) => merged.get(code)!);
}

export function parseOfficeInvoiceRows(rows: string[][]): OfficeInvoiceParseResult {
  const invoices: ParsedOfficeInvoice[] = [];
  const skipped: OfficeInvoiceSkipped[] = [];
  let current: (ParsedOfficeInvoice & { rawLines: ParsedOfficeInvoiceLine[] }) | null = null;

  const finishCurrent = () => {
    if (!current) return;
    if (current.rawLines.length === 0) {
      skipped.push({ reason: "empty", invoice_no: current.invoice_no });
    } else {
      invoices.push({
        invoice_no: current.invoice_no,
        date: current.date,
        customer: current.customer,
        salesperson: current.salesperson,
        so: current.so,
        lines: mergeLines(current.rawLines),
      });
    }
    current = null;
  };

  for (const raw of rows) {
    const row = raw.map((value) => String(value ?? "").trim());
    if (row.every((value) => !value)) continue;
    if (isFooter(row)) continue;

    const date = cell(row, 1);
    const invoiceNo = cell(row, 3);
    const customer = cell(row, 4);
    const salesperson = cell(row, 5);
    const lineNo = cell(row, 6);
    const code = cell(row, 7);
    const desc = cell(row, 8);
    const qtyValue = cell(row, 9);
    const unit = cell(row, 10);
    const so = cell(row, 15);

    const isDoc = DATE_RE.test(date.replace(/^\*/, "")) && Boolean(invoiceNo);
    const isItem = !isDoc && LINE_NO_RE.test(lineNo) && Boolean(code);

    if (isDoc) {
      finishCurrent();
      if (isCancelled(date, invoiceNo, customer)) {
        skipped.push({ reason: "cancelled", invoice_no: invoiceNo.replace(/^\*/, "") });
        current = null;
        continue;
      }
      current = {
        invoice_no: invoiceNo,
        date,
        customer,
        salesperson,
        so,
        lines: [],
        rawLines: [],
      };
      continue;
    }

    if (isItem) {
      if (!current) continue;
      const qty = parseQty(qtyValue);
      if (qty == null || qty <= 0) continue;
      if (isFreight(code, desc, unit)) {
        skipped.push({ reason: "freight", invoice_no: current.invoice_no, code, desc });
        continue;
      }
      current.rawLines.push({ code, desc, qty, unit });
    }
  }
  finishCurrent();
  return { invoices, skipped };
}

export function parseOfficeInvoiceReport(buffer: Buffer, fileName = "report.csv"): OfficeInvoiceParseResult {
  if (buffer.length === 0) throw new Error("ไฟล์ว่าง");
  if (buffer.length > MAX_FILE_SIZE_BYTES) throw new Error("ไฟล์ใหญ่เกิน 5MB");
  const rows = isXlsx(buffer, fileName)
    ? rowsFromWorkbook(buffer)
    : parseCsvRows(decodeOfficeReportText(buffer));
  const result = parseOfficeInvoiceRows(rows);
  if (result.invoices.length === 0 && result.skipped.length === 0) {
    throw new Error("ไม่พบใบกำกับสินค้าในไฟล์");
  }
  return result;
}

export const OFFICE_INVOICE_MAX_FILE_BYTES = MAX_FILE_SIZE_BYTES;

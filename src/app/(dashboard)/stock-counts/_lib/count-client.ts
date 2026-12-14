import type { CountProduct, RoundReport } from "@/types/count-round";
import { addCountQuantity, countComparisonLabel } from "@/lib/count-comparison";

const endpoint = "/api/stock-counts/rounds";

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok || !body.success) throw new Error(body.message || "ติดต่อระบบตรวจนับไม่สำเร็จ");
  return body.data;
}

export async function getCount<T>(params: Record<string, string> = {}, signal?: AbortSignal) {
  return read<T>(await fetch(endpoint + "?" + new URLSearchParams(params), { cache: "no-store", signal }));
}

export async function sendCount<T>(body: Record<string, unknown>) {
  return read<T>(await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

export async function sendGuestCount<T>(body: Record<string, unknown>, token = "") {
  return read<T>(await fetch("/api/count-entry", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Count-Session": token },
    body: JSON.stringify(body),
  }));
}

export function dateLabel(date: string) {
  return new Date(date).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "medium" });
}

export function compareRound(report: RoundReport) {
  if (!report.reference) return [];
  const totals = new Map<string, CountProduct & { counted: number | null; expected: number | null }>();
  function add(row: CountProduct, field: "counted" | "expected", quantity: number) {
    const total = totals.get(row.product_id) ?? { ...row, counted: null, expected: null };
    total[field] = addCountQuantity(total[field] ?? 0, quantity);
    totals.set(row.product_id, total);
  }
  for (const row of report.expected ?? []) add(row, "expected", row.expected_qty);
  for (const row of report.entries) add(row, "counted", row.quantity);
  return Array.from(totals.values());
}

export async function downloadRound(report: RoundReport, warehouseName: string) {
  const XLSX = await import("xlsx");
  const data = [["โกดัง", "ชั้น", "รหัสสินค้า", "ชื่อสินค้า", "จำนวนที่นับได้", "หน่วย", "ผู้ตรวจนับ", "เวลาบันทึก (ไทย)", "เลขบาร์โค้ด"],
    ...report.entries.map(row => [warehouseName, row.shelf_code, row.sku, row.product_name, row.quantity, row.base_unit, row.counter_name, dateLabel(row.counted_at), row.barcode])];
  const sheet = XLSX.utils.aoa_to_sheet(data);
  sheet["!cols"] = [22,18,20,45,18,12,24,28,24].map(wch => ({ wch }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "ผลตรวจนับ");
  if (report.reference) {
    const comparison = [["โกดัง", "รหัสสินค้า", "ชื่อสินค้า", "จำนวนตามไฟล์", "จำนวนที่นับได้", "หน่วย", "ผลเทียบยอด"],
      ...compareRound(report).map(row => [warehouseName, row.sku, row.product_name, row.expected, row.counted, row.base_unit,
        countComparisonLabel(row.expected, row.counted, Boolean(report.round.closed_at))])];
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(comparison), "เทียบยอด");
  }
  XLSX.writeFile(workbook, `ตรวจนับ-${warehouseName}-${report.round.round_id}.xlsx`);
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "ติดต่อระบบตรวจนับไม่สำเร็จ กรุณาลองอีกครั้ง";
}

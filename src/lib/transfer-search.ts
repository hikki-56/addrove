import { matchesBarcodeLast4 } from "@/lib/barcode-utils";
import { parseTransferMetadata, type TransferNotification } from "@/lib/transfer-notification-utils";

/** ฟิลด์ที่ใช้ค้นหา/แสดงบนการ์ดงานเบิก (ค่าว่างจะ fallback ไปใช้ค่าใน note ตามที่การ์ดแสดง) */
export interface TransferSearchFields {
  docNo: string;
  sku: string;
  barcode: string;
  productName: string;
}

type SearchableTransfer = Pick<TransferNotification, "doc_no" | "sku" | "barcode" | "product_name" | "note">;

export function getTransferSearchFields(t: SearchableTransfer): TransferSearchFields {
  const meta = parseTransferMetadata(t.note);
  const rawBarcode = t.barcode && t.barcode.trim() !== "-" ? t.barcode.trim() : "";
  return {
    docNo: (t.doc_no || "").trim(),
    sku: (t.sku || "").trim() || (meta.sku || "").trim(),
    barcode: rawBarcode || (meta.barcode || "").trim(),
    productName: (t.product_name || "").trim() || (meta.product_name || "").trim(),
  };
}

/** คำค้นเลข 4 หลักพอดี = ค้นจาก 4 ตัวท้ายของบาร์โค้ด (กติกาเดียวกับ ProductSearchInput) */
export function isLast4Query(query: string): boolean {
  return /^\d{4}$/.test(query.trim());
}

export function matchesTransferSearch(t: SearchableTransfer, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const f = getTransferSearchFields(t);
  if (isLast4Query(q)) return matchesBarcodeLast4(q, f.barcode, f.sku);
  return [f.docNo, f.sku, f.barcode, f.productName].some((v) => v.toLowerCase().includes(q));
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

/**
 * แบ่งข้อความเป็นส่วนที่ตรง/ไม่ตรงกับคำค้น เพื่อไฮไลต์
 * - เลข 4 หลัก: ไฮไลต์เฉพาะ 4 ตัวท้ายของข้อความ (ถ้าลงท้ายด้วยเลขนั้น) — ใช้กับช่องบาร์โค้ด/SKU
 * - อย่างอื่น: ทุกตำแหน่งที่ตรง ไม่สนตัวพิมพ์เล็ก/ใหญ่
 */
export function splitHighlight(text: string, rawQuery: string): HighlightPart[] {
  const q = rawQuery.trim();
  if (!q || !text) return [{ text, match: false }];
  if (isLast4Query(q)) {
    if (text.toLowerCase().endsWith(q.toLowerCase())) {
      const cut = text.length - q.length;
      return [
        ...(cut > 0 ? [{ text: text.slice(0, cut), match: false }] : []),
        { text: text.slice(cut), match: true },
      ];
    }
    return [{ text, match: false }];
  }
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const parts: HighlightPart[] = [];
  let pos = 0;
  while (pos < text.length) {
    const idx = lowerText.indexOf(lowerQ, pos);
    if (idx === -1) break;
    if (idx > pos) parts.push({ text: text.slice(pos, idx), match: false });
    parts.push({ text: text.slice(idx, idx + q.length), match: true });
    pos = idx + q.length;
  }
  if (pos < text.length) parts.push({ text: text.slice(pos), match: false });
  return parts.length > 0 ? parts : [{ text, match: false }];
}
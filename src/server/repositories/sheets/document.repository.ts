import {
  readSheet,
  appendRows,
  updateRow,
  SHEETS,
  clearSheetCache,
  updateDocumentProgressCell,
} from "@/server/google-sheets/client";
import { withKeyedLock } from "@/server/keyed-lock";
import type { DocumentMutator, IDocumentRepository } from "../interfaces";
import type { Document, DocumentType } from "@/types/models";

// Business writes update A:I under a per-document lock inside one instance.
// Transient progress writes J separately so late progress cannot regress submission.
function documentRowLockKey(id: string): string {
  return `sheet-doc-row:${String(id || "").trim().toLowerCase()}`;
}
import type { MovementFilterInput } from "@/types/api";
import { generateUuid } from "@/lib/id";

// A:I: document_id, document_no, document_type, reference_no, document_date, status, note, created_by, created_at.
// J (optional): transfer progress JSON, ignored once the document leaves PENDING.
function rowToDocument(row: string[]): Document {
  const document: Document = {
    document_id: row[0] ?? "",
    document_no: row[1] ?? "",
    document_type: row[2] as DocumentType,
    reference_no: row[3] ?? "",
    document_date: row[4] ?? "",
    status: (row[5] as Document["status"]) ?? "DRAFT",
    note: row[6] ?? "",
    created_by: row[7] ?? "",
    created_at: row[8] ?? "",
  };
  // Column J is optional progress only. Final states always use the authoritative note in G.
  if (document.document_type === "TRANSFER" && document.status === "PENDING" && row[9]) {
    try {
      const progress = JSON.parse(row[9]);
      let meta: Record<string, unknown>;
      try { meta = JSON.parse(document.note || "{}"); }
      catch { meta = { original_note: document.note }; }
      if (progress.kind === "stockify-transfer-progress-v1" && (progress.edit_revision ?? 0) === (meta.edit_revision ?? 0) && Number(progress.current_step) >= (Number(meta.current_step) || 0)) {
        document.note = JSON.stringify({ ...meta,
          current_step: progress.current_step, current_step_text: progress.current_step_text,
          last_active_at: progress.last_active_at, last_active_user_id: progress.last_active_user_id,
        });
      }
    } catch { /* Legacy or malformed cells do not hide the original document. */ }
  }
  return document;
}

function documentToRow(d: Document): string[] {
  return [
    d.document_id,
    d.document_no,
    d.document_type,
    d.reference_no,
    d.document_date,
    d.status,
    d.note,
    d.created_by,
    d.created_at,
  ];
}

const TYPE_PREFIX: Record<DocumentType, string> = {
  OPENING: "OP",
  RECEIVE: "RCV",
  RECEIVE_PLAN: "PLN",
  ISSUE: "ISS",
  MOVE: "MOV",
  TRANSFER: "TRF",
  ADJUST: "ADJ",
  REVERSAL: "REV",
  OUTBOUND_ORDER: "BIL",
  OUTBOUND_BOX: "BX",
  SHIPMENT: "SHP",
  WORK_ORDER: "TV",
};

const globalForDocs = globalThis as unknown as {
  inMemoryDocs?: Document[];
};
if (!globalForDocs.inMemoryDocs) {
  globalForDocs.inMemoryDocs = [];
}
const inMemoryDocs = globalForDocs.inMemoryDocs;

export class SheetsDocumentRepository implements IDocumentRepository {
  /**
   * Read raw sheet rows WITHOUT mixing in-memory docs.
   * Returns the actual rows from Google Sheets, preserving real row indices.
   * Write paths must forceFresh — a stale cached read would write old status back over the sheet.
   */
  private async getSheetRows(options?: { forceFresh?: boolean }): Promise<string[][]> {
    return await readSheet(SHEETS.DOCUMENTS, "A2:J", options).catch(() => []);
  }

  /**
   * Get all documents (sheet + in-memory), used for queries (findAll, findById, etc.)
   * NOTE: Do NOT use the returned array indices for updateRow — use getSheetRows() instead.
   */
  private async getAllRows(options?: { forceFresh?: boolean }): Promise<string[][]> {
    const rows = await this.getSheetRows(options);
    const existingIds = new Set<string>(rows.map((r) => r[0]));

    const combined = [...rows];
    for (const memDoc of inMemoryDocs) {
      if (!existingIds.has(memDoc.document_id)) {
        combined.push(documentToRow(memDoc));
      }
    }

    return combined;
  }

  async findAll(
    filters: MovementFilterInput
  ): Promise<{ data: Document[]; total: number }> {
    const rows = await this.getAllRows();
    let docs = rows.filter((r) => r[0]).map(rowToDocument);
    if (filters.document_type) {
      docs = docs.filter((d) => d.document_type === filters.document_type);
    }
    if (filters.document_no) {
      docs = docs.filter((d) =>
        d.document_no
          .toLowerCase()
          .includes(filters.document_no!.toLowerCase())
      );
    }
    if (filters.date_from) {
      docs = docs.filter((d) => d.document_date >= filters.date_from!);
    }
    if (filters.date_to) {
      docs = docs.filter((d) => d.document_date <= filters.date_to!);
    }
    const total = docs.length;
    const start = (filters.page - 1) * filters.limit;
    return { data: docs.slice(start, start + filters.limit), total };
  }

  async findById(id: string, options?: { forceFresh?: boolean }): Promise<Document | null> {
    // ห้ามอ่านจากแคช 30 วิ เมื่อจะเอาผลไปแก้ note กลับลงชีต (read-modify-write)
    // ไม่งั้น note ที่เพิ่งถูกเขียนโดย request อื่น (submit/approve/progress พร้อมกัน)
    // จะโดนเขียนทับด้วยข้อมูลเก่าจน metadata สินค้าหาย
    const rows = await this.getAllRows(options);
    const row = rows.find((r) => r[0] === id);
    return row ? rowToDocument(row) : null;
  }

  async existsByIdempotencyKey(key: string): Promise<boolean> {
    const rows = await this.getAllRows();
    return rows.some((row) => {
      if (!row[0] || !row[6]?.startsWith("{")) return false;
      try {
        return JSON.parse(row[6]).idempotency_key === key;
      } catch {
        return false;
      }
    });
  }

  async findByNo(no: string, options?: { forceFresh?: boolean }): Promise<Document | null> {
    const rows = await this.getAllRows(options);
    const row = rows.find((r) => r[1] === no);
    return row ? rowToDocument(row) : null;
  }

  async create(
    doc: Omit<Document, "document_id" | "document_no" | "created_at">
  ): Promise<Document> {
    // ออกเลข + append ต้องอยู่ใน lock เดียวกัน (ต่อประเภทเอกสาร) — ไม่งั้นสอง request ที่
    // สร้างพร้อมกัน (client ยิงหลายรายการด้วย Promise.all) อ่าน maxSeq พร้อมกันแล้วได้
    // document_no เดียวกันหลายแถว ทำให้ findByNo ชี้แถวผิดและรายการโชว์ซ้ำในหน้ารออนุมัติ
    return withKeyedLock(`sheet-docno:${doc.document_type}`, async () => {
      const document_no = await this.generateDocumentNo(doc.document_type);
      const now = new Date().toISOString();
      const newDoc: Document = {
        ...doc,
        document_id: `doc-${generateUuid()}`,
        document_no,
        created_at: now,
      };

      inMemoryDocs.unshift(newDoc);

      try {
        await appendRows(SHEETS.DOCUMENTS, [documentToRow(newDoc)]);
        // Doc ถูก sync ลง Sheets สำเร็จแล้ว → ลบออกจาก inMemoryDocs
        // เพื่อป้องกัน race condition ระหว่าง server restart (HMR/cold-start)
        const syncedIdx = inMemoryDocs.findIndex((d) => d.document_id === newDoc.document_id);
        if (syncedIdx !== -1) inMemoryDocs.splice(syncedIdx, 1);
        // Clear cache หลัง write สำเร็จ เพื่อให้ read ถัดไปได้ข้อมูลใหม่
        clearSheetCache(SHEETS.DOCUMENTS);
      } catch (err) {
        console.warn("[SheetsDocumentRepository] Google Sheets append failed, stored in memory fallback:", err);
      }

      return newDoc;
    });
  }

  async updateStatus(
    id: string,
    status: Document["status"]
  ): Promise<void> {
    return withKeyedLock(documentRowLockKey(id), async () => {
      // Update in-memory document status
      const memDoc = inMemoryDocs.find((d) => d.document_id === id || d.document_no === id);
      if (memDoc) {
        memDoc.status = status;
      }

      // Use raw sheet rows to get correct row index for Google Sheets (fresh read, not 30s cache)
      const sheetRows = await this.getSheetRows({ forceFresh: true });
      const idx = sheetRows.findIndex((r) => r[0] === id || r[1] === id);

      if (idx === -1) {
        // ห้ามแค่ warn แล้วตอบสำเร็จ — ไม่งั้นผู้เรียก (เช่น route อนุมัติ) จะบอกผู้ใช้ว่าสำเร็จ
        // ทั้งที่สถานะในชีตยังเดิม ทำให้เอกสารติดหน้ารออนุมัติ
        throw new Error(`อัปเดตสถานะไม่สำเร็จ: ไม่พบเอกสาร "${id}" ในชีต Documents`);
      }

      {
        const doc = rowToDocument(sheetRows[idx]);
        doc.status = status;
        // สำคัญ: ถ้า memDoc มี note ที่ถูกอัปเดตแล้ว (เช่น moved_by ถูก set โดย submitTransferMove/completeTransfer)
        // ให้ sync note นั้นกลับลงไปใน Sheets ด้วย เพื่อไม่ให้ข้อมูล metadata หาย
        if (memDoc?.note && memDoc.note !== doc.note) {
          doc.note = memDoc.note;
        }
        // idx is 0-based from row 2 in sheets, so actual row = idx + 2
        await updateRow(SHEETS.DOCUMENTS, idx + 2, documentToRow(doc));
        // Clear cache หลัง write สำเร็จ เพื่อป้องกัน stale read จาก race condition
        clearSheetCache(SHEETS.DOCUMENTS);
      }
    });
  }

  async updateNote(
    id: string,
    note: string
  ): Promise<void> {
    return withKeyedLock(documentRowLockKey(id), async () => {
      // Update in-memory document note
      const memDoc = inMemoryDocs.find((d) => d.document_id === id || d.document_no === id);
      if (memDoc) {
        memDoc.note = note;
      }

      // Use raw sheet rows to get correct row index for Google Sheets (fresh read, not 30s cache)
      const sheetRows = await this.getSheetRows({ forceFresh: true });
      const idx = sheetRows.findIndex((r) => r[0] === id || r[1] === id);

      if (idx === -1) {
        throw new Error(`อัปเดต note ไม่สำเร็จ: ไม่พบเอกสาร "${id}" ในชีต Documents`);
      }

      {
        const doc = rowToDocument(sheetRows[idx]);
        doc.note = note;
        // idx is 0-based from row 2 in sheets, so actual row = idx + 2
        await updateRow(SHEETS.DOCUMENTS, idx + 2, documentToRow(doc));
        clearSheetCache(SHEETS.DOCUMENTS);
      }
    });
  }

  async updateDoc(
    id: string,
    updates: Partial<Document>
  ): Promise<void> {
    return withKeyedLock(documentRowLockKey(id), async () => {
      const memDoc = inMemoryDocs.find((d) => d.document_id === id || d.document_no === id);
      if (memDoc) {
        Object.assign(memDoc, updates);
      }

      const sheetRows = await this.getSheetRows({ forceFresh: true });
      const idx = sheetRows.findIndex((r) => r[0] === id || r[1] === id);

      if (idx === -1) {
        throw new Error(`อัปเดตเอกสารไม่สำเร็จ: ไม่พบเอกสาร "${id}" ในชีต Documents`);
      }

      {
        const doc = rowToDocument(sheetRows[idx]);
        Object.assign(doc, updates);
        await updateRow(SHEETS.DOCUMENTS, idx + 2, documentToRow(doc));
        clearSheetCache(SHEETS.DOCUMENTS);
      }
    });
  }

  async mutateTransferProgress(id: string, mutator: DocumentMutator): Promise<Document | null> {
    // Separate lock and cell: submission does not wait for progress, even across instances.
    return withKeyedLock(`sheet-doc-progress:${id.trim().toLowerCase()}`, async () => {
      const rows = await this.getSheetRows({ forceFresh: true });
      const target = id.trim().toLowerCase();
      const idx = rows.findIndex(row => row[0]?.trim().toLowerCase() === target || row[1]?.trim().toLowerCase() === target);
      if (idx === -1) return null;
      const document = rowToDocument(rows[idx]);
      if (document.document_type !== "TRANSFER" || document.status !== "PENDING") return document;
      const updates = await mutator(document);
      if (!updates?.note) return document;
      if (rows[idx][9]) {
        let kind: unknown;
        try { kind = JSON.parse(rows[idx][9]).kind; } catch {}
        if (kind !== "stockify-transfer-progress-v1") throw new Error("Documents column J is already in use; cannot save transfer progress");
      }
      const meta = JSON.parse(updates.note);
      const progress = JSON.stringify({
        kind: "stockify-transfer-progress-v1",
        edit_revision: meta.edit_revision,
        current_step: meta.current_step,
        current_step_text: meta.current_step_text,
        last_active_at: meta.last_active_at,
        last_active_user_id: meta.last_active_user_id,
      });
      await updateDocumentProgressCell(idx + 2, progress);
      clearSheetCache(SHEETS.DOCUMENTS);
      return { ...document, note: updates.note };
    });
  }

  async mutate(id: string, mutator: DocumentMutator): Promise<Document | null> {
    return withKeyedLock(documentRowLockKey(id), async () => {
      const sheetRows = await this.getSheetRows({ forceFresh: true });
      const target = id.trim().toLowerCase();
      const idx = sheetRows.findIndex(
        (row) =>
          row[0]?.trim().toLowerCase() === target ||
          row[1]?.trim().toLowerCase() === target
      );
      if (idx === -1) return null;

      const document = rowToDocument(sheetRows[idx]);
      const updates = await mutator({ ...document });
      if (!updates) return document;

      Object.assign(document, updates);
      await updateRow(SHEETS.DOCUMENTS, idx + 2, documentToRow(document));
      clearSheetCache(SHEETS.DOCUMENTS);

      const memDoc = inMemoryDocs.find(
        (item) => item.document_id === document.document_id || item.document_no === document.document_no
      );
      if (memDoc) Object.assign(memDoc, updates);

      return document;
    });
  }

  async generateDocumentNo(type: DocumentType): Promise<string> {
    // อ่านแบบสด (ไม่ผ่านแคช 30 วินาที) และใช้ "เลขสูงสุดที่มีอยู่ + 1" ไม่ใช่ "จำนวนเอกสาร + 1"
    // จำนวนเอกสารเปลี่ยนได้จากการลบ/ข้อมูลเก่า และแคชทำให้สอง request ที่สร้างพร้อมกัน
    // ได้เลขเดียวกัน → เกิด document_no ซ้ำกันหลาย record ในชีต Documents
    const rows = await this.getAllRows({ forceFresh: true });
    const prefix = TYPE_PREFIX[type];
    const dateStr = new Date()
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, "");
    let maxSeq = 0;
    for (const r of rows) {
      if (r[2] !== type) continue;
      const m = String(r[1] || "").match(/-(\d+)$/);
      if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10));
    }
    const seq = String(maxSeq + 1).padStart(6, "0");
    return `${prefix}-${dateStr}-${seq}`;
  }
}

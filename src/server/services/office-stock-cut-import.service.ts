import { todayBangkokIsoDate } from "@/lib/express-status-utils";
import { parseOfficeInvoiceReport } from "@/lib/office-invoice-report";
import { matchOfficeInvoiceProduct } from "@/lib/office-invoice-match";
import { logAudit } from "@/server/audit";
import { claimIdempotencyKey, completeIdempotencyKey, failIdempotencyKey } from "@/server/idempotency";
import { formatStockLockKey, withStockLocks } from "@/server/locking";
import type { IStockRepository } from "@/server/repositories/interfaces";
import { getStorageDriver } from "@/server/repositories/storage-driver";
import type { Actor } from "@/server/security";
import type { Document } from "@/types/models";
import type {
  OfficeCutLineStatus,
  OfficeCutPreview,
  OfficeCutPreviewInvoice,
  OfficeCutPreviewLine,
} from "@/types/office-stock-cut";
import { allocateOfficeIssueLines, type OfficeStockPosition } from "./office-stock-cut.service";
import { postStockIssue } from "./stock/issue-stock";
import { StockValidationError } from "./stock/stock-errors";

export type {
  OfficeCutLineStatus,
  OfficeCutInvoiceStatus,
  OfficeCutPreviewLine,
  OfficeCutPreviewInvoice,
  OfficeCutPreview,
} from "@/types/office-stock-cut";

export class OfficeCutBlockedError extends Error {
  constructor(readonly preview: OfficeCutPreview) {
    super(`มีรายการที่ยังแก้ไม่ได้ ${preview.blocker_count} รายการ`);
    this.name = "OfficeCutBlockedError";
  }
}

export function officeInvoiceCutKey(invoiceNo: string): string {
  return `office-cut-${invoiceNo}`;
}

export function officeInvoiceDocumentDate(date: string): string {
  const match = date.trim().replace(/^\*/, "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return todayBangkokIsoDate();
  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = Number(match[3]);
  if (year >= 2400) year -= 543;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export async function loadOfficeStockPositions(repo: IStockRepository, warehouseId: string): Promise<OfficeStockPosition[]> {
  const [products, summaries, locations] = await Promise.all([
    repo.products.findAll({ activeOnly: true }),
    repo.stockSummary.findAll(warehouseId),
    repo.locations.findAll(warehouseId),
  ]);
  const productMap = new Map(products.filter((product) => product.active).map((product) => [product.product_id, product]));
  const locationMap = new Map(
    locations.filter((location) => location.active).flatMap((location) => [
      [location.location_id, location] as const,
      [location.location_code, location] as const,
    ]),
  );
  const result: OfficeStockPosition[] = [];
  for (const stock of summaries) {
    const product = productMap.get(stock.product_id);
    const location = locationMap.get(stock.location_id);
    const quantity = Number(stock.quantity);
    if (!product || !location || quantity <= 0) continue;
    result.push({
      product_id: product.product_id,
      product_name: product.product_name,
      location_id: location.location_id,
      location_code: location.location_code,
      quantity,
    });
  }
  return result;
}

function officeQtyByProduct(positions: OfficeStockPosition[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of positions) {
    totals.set(row.product_id, Math.round(((totals.get(row.product_id) ?? 0) + row.quantity) * 1000) / 1000);
  }
  return totals;
}

function alreadyCutDocumentNo(payload?: string): string | undefined {
  if (!payload) return undefined;
  try {
    const parsed = JSON.parse(payload) as { document_no?: string };
    return parsed.document_no;
  } catch {
    return undefined;
  }
}

export async function buildOfficeInvoiceCutPreview(
  repo: IStockRepository,
  officeId: string,
  buffer: Buffer,
  fileName: string,
): Promise<OfficeCutPreview> {
  const parsed = parseOfficeInvoiceReport(buffer, fileName);
  const [products, positions] = await Promise.all([
    repo.products.findAll({ activeOnly: true }),
    loadOfficeStockPositions(repo, officeId),
  ]);
  const officeQty = officeQtyByProduct(positions);
  const remaining = new Map(officeQty);
  const invoices: OfficeCutPreviewInvoice[] = [];

  for (const invoice of parsed.invoices) {
    const record = await repo.idempotency.findByKey(officeInvoiceCutKey(invoice.invoice_no));
    const alreadyCut = record?.status === "COMPLETED";
    const lines: OfficeCutPreviewLine[] = [];

    for (const line of invoice.lines) {
      const match = matchOfficeInvoiceProduct(line.code, line.desc, line.unit, products);
      const product = match.product;
      const available = product ? (officeQty.get(product.product_id) ?? 0) : 0;
      let status: OfficeCutLineStatus;
      if (alreadyCut) {
        status = "already_cut";
      } else if (match.status !== "ok") {
        status = match.status;
      } else {
        const left = remaining.get(product!.product_id) ?? 0;
        if (left + 1e-9 < line.qty) status = "insufficient";
        else {
          status = "ok";
          remaining.set(product!.product_id, Math.round((left - line.qty) * 1000) / 1000);
        }
      }
      lines.push({
        code: line.code,
        desc: line.desc,
        qty: line.qty,
        unit: line.unit,
        sku: product?.sku,
        product_id: product?.product_id,
        product_name: product?.product_name,
        base_unit: product?.base_unit || (product ? "ชิ้น" : undefined),
        office_qty: available,
        status,
      });
    }

    invoices.push({
      invoice_no: invoice.invoice_no,
      date: invoice.date,
      customer: invoice.customer,
      salesperson: invoice.salesperson,
      status: alreadyCut ? "already_cut" : lines.some((line) => line.status !== "ok") ? "blocked" : "ok",
      document_no: alreadyCut ? alreadyCutDocumentNo(record?.response_payload) : undefined,
      lines,
    });
  }

  const blockerCount = invoices
    .filter((invoice) => invoice.status === "blocked")
    .reduce((sum, invoice) => sum + invoice.lines.filter((line) => line.status !== "ok" && line.status !== "already_cut").length, 0);

  return {
    file_name: fileName,
    invoices,
    skipped: parsed.skipped,
    blocked: blockerCount > 0,
    blocker_count: blockerCount,
    already_cut_count: invoices.filter((invoice) => invoice.status === "already_cut").length,
    pending_count: invoices.filter((invoice) => invoice.status === "ok").length,
  };
}

function invoiceNote(invoice: OfficeCutPreviewInvoice, sourceFile: string): string {
  return JSON.stringify({
    kind: "office_stock_cut",
    customer: invoice.customer,
    invoice_no: invoice.invoice_no,
    salesperson: invoice.salesperson,
    source_file: sourceFile,
  });
}

export async function importOfficeInvoiceCuts(
  repo: IStockRepository,
  officeId: string,
  buffer: Buffer,
  fileName: string,
  actor: Actor,
): Promise<{ preview: OfficeCutPreview; documents: Document[] }> {
  const preview = await buildOfficeInvoiceCutPreview(repo, officeId, buffer, fileName);
  if (preview.blocked) throw new OfficeCutBlockedError(preview);
  const pending = preview.invoices.filter((invoice) => invoice.status === "ok");
  if (!pending.length) return { preview, documents: [] };

  const productIds = [...new Set(pending.flatMap((invoice) => invoice.lines.map((line) => line.product_id!).filter(Boolean)))];
  const lockKeys = productIds.map((productId) => formatStockLockKey(officeId, "*", productId));

  return withStockLocks(lockKeys, async () => {
    const fresh = await buildOfficeInvoiceCutPreview(repo, officeId, buffer, fileName);
    if (fresh.blocked) throw new OfficeCutBlockedError(fresh);
    const ready = fresh.invoices.filter((invoice) => invoice.status === "ok");
    const positions = await loadOfficeStockPositions(repo, officeId);
    const documents: Document[] = [];

    for (const invoice of ready) {
      const key = officeInvoiceCutKey(invoice.invoice_no);
      const payload = {
        warehouse_id: officeId,
        invoice_no: invoice.invoice_no,
        source_file: fileName,
        lines: invoice.lines.map((line) => ({ product_id: line.product_id, quantity: line.qty })),
      };
      try {
        const claim = await claimIdempotencyKey<Document>(repo.idempotency, key, "OFFICE_STOCK_CUT", actor.id, payload);
        if (claim.isReplay && claim.cachedResult) {
          documents.push(claim.cachedResult);
          continue;
        }
        const allocated = allocateOfficeIssueLines(
          positions,
          invoice.lines.map((line) => ({ product_id: line.product_id!, quantity: line.qty })),
          "ไม่พบสต็อกสำนักงานใหญ่ของสินค้าในไฟล์",
        );
        for (const position of positions) {
          for (const issued of allocated.lines.filter((line) => line.product_id === position.product_id && line.location_id === position.location_id)) {
            position.quantity = Math.round((position.quantity - issued.qty) * 1000) / 1000;
          }
        }
        const locationLocks = allocated.lines.map((line) => formatStockLockKey(officeId, line.location_id, line.product_id));
        const doc = await withStockLocks(locationLocks, () => postStockIssue({ repo }, {
          lines: allocated.lines,
          warehouse_id: officeId,
          user_id: actor.id,
          note: invoiceNote(invoice, fileName),
          document_date: officeInvoiceDocumentDate(invoice.date),
          reference_no: invoice.invoice_no,
          idempotency_key: key,
        }, allocated.locationCodes));
        const completion = completeIdempotencyKey(repo.idempotency, key, doc);
        if (getStorageDriver() === "postgres") await completion;
        else completion.catch((error) => console.warn("[OfficeCutImport] idempotency complete error (non-fatal):", error));
        const audit = logAudit(repo.audit, {
          correlationId: actor.correlationId,
          idempotencyKey: key,
          actorId: actor.id,
          actorRole: actor.role,
          action: "STOCK_OFFICE_CUT",
          resourceType: "Document",
          resourceId: doc.document_id,
          warehouseId: officeId,
          outcome: "SUCCESS",
        });
        if (getStorageDriver() === "postgres") await audit;
        else audit.catch((error) => console.warn("[OfficeCutImport] audit log error (non-fatal):", error));
        documents.push(doc);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await failIdempotencyKey(repo.idempotency, key, message);
        throw error;
      }
    }

    return { preview: fresh, documents };
  });
}

export function assertOfficeWarehouse(officeId: string | undefined): string {
  if (!officeId) throw new StockValidationError("ไม่พบคลังสำนักงานใหญ่ที่เปิดใช้งาน");
  return officeId;
}


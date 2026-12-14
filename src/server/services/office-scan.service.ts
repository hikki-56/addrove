import { z } from "zod";
import { hasOfficeInventoryBarcode } from "@/lib/office";
import type { IStockRepository } from "@/server/repositories/interfaces";
import { getStorageDriver } from "@/server/repositories/storage-driver";
import { isAuthorized, PERMISSIONS, type Actor } from "@/server/security";
import { recordOpeningStock } from "@/server/services/create-product";
import { getOfficeProducts } from "@/server/services/office.service";
import { executeAtomicOperation } from "@/server/services/stock/atomic-stock-executor";
import { StockConflictError, StockValidationError } from "@/server/services/stock/stock-errors";
import { CreateMasterProductSchema, CreateProductSchema } from "@/types/api";
import type { OfficeScanResult } from "@/types/office";

export const OfficeScanSchema = z.strictObject({
  barcode: z.string().trim().refine(hasOfficeInventoryBarcode, "กรุณาสแกนบาร์โค้ด 8 หรือ 13 หลัก"),
  idempotency_key: z.uuid(),
  product_id: z.string().min(1).optional(),
  details: CreateMasterProductSchema.pick({ sku: true, product_name: true, base_unit: true }).optional(),
});

export function canAddOfficeStock(actor: Actor, officeId: string) {
  return getStorageDriver() === "postgres" && actor.role !== "VIEWER"
    && isAuthorized(actor, PERMISSIONS.STOCK_MOVE, officeId) && isAuthorized(actor, PERMISSIONS.STOCK_RECEIVE, officeId);
}

async function inspectBarcode(repo: IStockRepository, officeId: string, barcode: string) {
  const product = await repo.products.findByBarcode(barcode);
  if (product && !product.active) throw new StockValidationError("สินค้าบาร์โค้ดนี้ปิดใช้งาน");
  if (product && await repo.movements.getWarehouseBalance(product.product_id, officeId) > 0) {
    const positions = await getOfficeProducts(repo, officeId, false, code => code.trim() === barcode);
    if (!positions.length) throw new StockConflictError("สินค้ามียอดในตำแหน่งออฟฟิศที่ปิดใช้งาน");
    return { product, positions };
  }
  return { product, positions: null };
}

export async function previewOfficeScan(repo: IStockRepository, officeId: string, barcode: string): Promise<OfficeScanResult> {
  const { product, positions } = await inspectBarcode(repo, officeId, barcode);
  if (positions) return { status: "exists", positions };
  if (!product) return { status: "needs_details" };
  const { product_id, sku, product_name, base_unit } = product;
  return { status: "confirm", product: { product_id, sku, barcode, product_name, base_unit: base_unit || "ชิ้น" } };
}

// Recheck inside the write transaction in case another device added stock after preview.
export async function scanOfficeStock(repo: IStockRepository, officeId: string, actor: Actor,
  input: z.infer<typeof OfficeScanSchema>): Promise<OfficeScanResult> {
  const { barcode, details } = input;
  const { product, positions: existing } = await inspectBarcode(repo, officeId, barcode);
  if (input.product_id && input.product_id !== product?.product_id) {
    throw new StockConflictError("สินค้าในทะเบียนเปลี่ยนแล้ว กรุณาสแกนใหม่");
  }
  if (existing) return { status: "exists", positions: existing };
  if (product && details) return previewOfficeScan(repo, officeId, barcode);
  if (!product && !details) return { status: "needs_details" };
  await executeAtomicOperation({
    repo, operationType: "OFFICE_SCAN", idempotencyKey: `office-scan-${input.idempotency_key}`,
    actorId: actor.id, actorRole: actor.role, correlationId: actor.correlationId, warehouseId: officeId,
    lockKeys: [`office-scan:${officeId}:${barcode}`], auditAction: "STOCK_OFFICE_SCAN",
    payload: { officeId, barcode, ...details, actor_id: actor.id },
    execute: async () => {
      let item = product;
      if (!item) {
        if (!details) throw new StockValidationError("กรุณากรอกข้อมูลสินค้า");
        if (await repo.products.findBySku(details.sku)) throw new StockConflictError("รหัสสินค้านี้มีในทะเบียนแล้ว กรุณาใช้รหัสอื่น");
        item = await repo.products.create(CreateProductSchema.parse({ ...details, barcode, category: "ทั่วไป" }));
      }
      return recordOpeningStock(repo, item, officeId, "", 1, { id: actor.id, name: actor.username });
    },
  });
  const positions = await getOfficeProducts(repo, officeId, false, code => code.trim() === barcode);
  if (!positions.length) throw new StockConflictError("ยอดสต็อกออฟฟิศเปลี่ยนแล้ว กรุณาสแกนใหม่");
  return { status: "added", positions };
}

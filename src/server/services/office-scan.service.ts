import { z } from "zod";
import { hasOfficeInventoryBarcode } from "@/lib/office";
import type { IStockRepository } from "@/server/repositories/interfaces";
import { getStorageDriver } from "@/server/repositories/storage-driver";
import { isAuthorized, PERMISSIONS, type Actor } from "@/server/security";
import { recordOpeningStock } from "@/server/services/create-product.service";
import { getOfficeProducts } from "@/server/services/office.service";
import { executeAtomicOperation } from "@/server/services/stock/atomic-stock-executor";
import { StockConflictError, StockValidationError } from "@/server/services/stock/stock-errors";
import { CreateMasterProductSchema, CreateProductSchema } from "@/types/api";
import type { OfficeScanResult } from "@/types/office";

export const OfficeScanSchema = z.strictObject({
  barcode: z.string().trim().refine(hasOfficeInventoryBarcode, "กรุณาสแกนบาร์โค้ด 8 หรือ 13 หลัก"),
  idempotency_key: z.uuid(),
  details: CreateMasterProductSchema.pick({ sku: true, product_name: true, base_unit: true }).optional(),
});

export function canAddOfficeStock(actor: Actor, officeId: string) {
  return getStorageDriver() === "postgres" && actor.role !== "VIEWER"
    && isAuthorized(actor, PERMISSIONS.STOCK_MOVE, officeId) && isAuthorized(actor, PERMISSIONS.STOCK_RECEIVE, officeId);
}

// Called inside the request transaction. The database serializes the opening-balance
// check with product creation and posting, including scans from other devices.
export async function scanOfficeStock(repo: IStockRepository, officeId: string, actor: Actor,
  input: z.infer<typeof OfficeScanSchema>): Promise<OfficeScanResult> {
  const { barcode, details } = input;
  const product = await repo.products.findByBarcode(barcode);
  if (product && !product.active) throw new StockValidationError("สินค้าบาร์โค้ดนี้ปิดใช้งาน");
  if (!product && !details) return { status: "needs_details" };
  const readPositions = () => getOfficeProducts(repo, officeId, false, code => code.trim() === barcode);
  if (product && await repo.movements.getWarehouseBalance(product.product_id, officeId) > 0) {
    const positions = await readPositions();
    if (!positions.length) throw new StockConflictError("สินค้ามียอดในตำแหน่งออฟฟิศที่ปิดใช้งาน");
    return { status: "exists", positions };
  }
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
  const positions = await readPositions();
  if (!positions.length) throw new StockConflictError("ยอดสต็อกออฟฟิศเปลี่ยนแล้ว กรุณาสแกนใหม่");
  return { status: "added", positions };
}

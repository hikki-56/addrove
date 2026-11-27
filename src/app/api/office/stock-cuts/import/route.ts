import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isOfficeWarehouse } from "@/lib/office";
import { OFFICE_INVOICE_MAX_FILE_BYTES } from "@/lib/office-invoice-report";
import { errorResponse, forbiddenResponse, successResponse, unauthorizedResponse } from "@/server/api-response";
import { getAuthSession } from "@/server/auth-session";
import { getRepository } from "@/server/repositories";
import { authorize, createActorFromSession, PERMISSIONS, SecurityError } from "@/server/security";
import { importOfficeInvoiceCuts, OfficeCutBlockedError } from "@/server/services/office-stock-cut-import.service";
import { mapStockErrorToResponse } from "@/server/services/stock/stock-error-mapper";
import { StockNotFoundError } from "@/server/services/stock/stock-errors";
import { withStorageRequest } from "@/server/storage-transaction";

export const maxDuration = 60;

async function readUpload(req: NextRequest): Promise<{ buffer: Buffer; fileName: string }> {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    throw new Error("กรุณาเลือกไฟล์ใบกำกับสินค้า");
  }
  if (file.size > OFFICE_INVOICE_MAX_FILE_BYTES) throw new Error("ไฟล์ใหญ่เกิน 5MB");
  const buffer = Buffer.from(await file.arrayBuffer());
  const fileName = "name" in file && typeof file.name === "string" && file.name.trim() ? file.name.trim() : "report.csv";
  return { buffer, fileName };
}

async function handle(req: NextRequest) {
  try {
    const actor = await createActorFromSession(req, await getAuthSession(req));
    if (!actor) return unauthorizedResponse();
    authorize(actor, PERMISSIONS.OFFICE_STOCK_CUT);
    const repo = getRepository();
    const office = (await repo.warehouses.findAll()).find((warehouse) => warehouse.active && isOfficeWarehouse(warehouse));
    if (!office) throw new StockNotFoundError("ไม่พบคลังสำนักงานใหญ่ที่เปิดใช้งาน");
    authorize(actor, PERMISSIONS.OFFICE_STOCK_CUT, office.warehouse_id);
    const { buffer, fileName } = await readUpload(req);
    const result = await importOfficeInvoiceCuts(repo, office.warehouse_id, buffer, fileName, actor);
    return successResponse(result, "ตัดสต็อกสำนักงานใหญ่แล้ว", 201);
  } catch (error) {
    if (error instanceof OfficeCutBlockedError) {
      return NextResponse.json(
        { success: false, message: error.message, data: error.preview },
        { status: 409 },
      );
    }
    if (error instanceof SecurityError) return forbiddenResponse(error.message);
    if (error instanceof Error && /กรุณาเลือกไฟล์|ไฟล์ใหญ่เกิน|ไฟล์ว่าง|ไม่พบใบกำกับ/.test(error.message)) {
      return errorResponse(error.message, 400);
    }
    return mapStockErrorToResponse(error);
  }
}

export const POST = withStorageRequest(handle);

import { NextRequest } from "next/server";
import { z } from "zod";
import { getAuthSession } from "@/server/auth-session";
import { createActorFromSession, authorize, isAuthorized, PERMISSIONS, SecurityError } from "@/server/security";
import { getRepository } from "@/server/repositories";
import { successResponse, unauthorizedResponse, forbiddenResponse, hasWarehouseAccess } from "@/server/api-response";
import { getOfficeSetup, getOfficeProducts, getOfficeHistory, getOfficeDestinations, resolveOfficeShelf, transferToOffice, OfficeTransferSchema } from "@/server/services/office.service";
import { mapStockErrorToResponse } from "@/server/services/stock/stock-error-mapper";
import { StockNotFoundError, StockValidationError } from "@/server/services/stock/stock-errors";
import { moveStock } from "@/server/services/stock/move-stock";
import { hasOfficeInventoryBarcode } from "@/lib/office";
import { withStorageRequest } from "@/server/storage-transaction";
import { canAddOfficeStock, OfficeScanSchema, previewOfficeScan, scanOfficeStock } from "@/server/services/office-scan.service";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const session = await getAuthSession(req);
    const actor = await createActorFromSession(req, session);
    if (!actor) return unauthorizedResponse();
    authorize(actor, PERMISSIONS.STOCK_VIEW);
    const repo = getRepository();
    const setup = await getOfficeSetup(repo);
    const canAccess = (id: string) => actor.role === "ADMIN" || hasWarehouseAccess(actor.warehouseAccess || "", id);
    const view = z.enum(["setup", "products", "inventory", "history", "scan"]).parse(req.nextUrl.searchParams.get("view") || "products");
    if (view === "inventory" || view === "scan") {
      authorize(actor, PERMISSIONS.OFFICE_VIEW);
      if (!setup.office) throw new StockNotFoundError("ยังไม่มีออฟฟิศที่เปิดใช้งาน");
      const officeId = setup.office.warehouse_id;
      if (view === "scan") {
        if (!canAddOfficeStock(actor, officeId)) return forbiddenResponse("คุณไม่มีสิทธิ์เพิ่มสต็อกออฟฟิศ");
        const barcode = OfficeScanSchema.shape.barcode.parse(req.nextUrl.searchParams.get("barcode"));
        return successResponse(await previewOfficeScan(repo, officeId, barcode));
      }
      const canMove = isAuthorized(actor, PERMISSIONS.STOCK_MOVE, officeId);
      const [products, shelves] = await Promise.all([
        getOfficeProducts(repo, officeId, false, hasOfficeInventoryBarcode), canMove ? getOfficeDestinations(officeId, setup.locations) : [],
      ]);
      return successResponse({
        products, canMove, canAdd: canAddOfficeStock(actor, officeId),
        locations: shelves.map(shelf => ({ ...shelf, location_id: shelf.location_id ?? shelf.planned_location_id })),
      });
    }
    if (view === "setup") return successResponse({ ...setup, warehouses: setup.warehouses.filter((w) => canAccess(w.warehouse_id)) });
    if (view === "history") {
      authorize(actor, PERMISSIONS.DOCUMENT_VIEW);
      const from = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().parse(req.nextUrl.searchParams.get("date_from") ?? undefined);
      return successResponse((await getOfficeHistory(repo, from)).filter((row) => canAccess(row.from_warehouse_id)));
    }
    const sourceId = req.nextUrl.searchParams.get("warehouse_id");
    const warehouseId = sourceId || setup.office?.warehouse_id;
    if (!warehouseId) throw new StockNotFoundError("ยังไม่มีออฟฟิศที่เปิดใช้งาน");
    // This menu grants employees a view of the fixed office warehouse, even
    // when their daily warehouse assignment is elsewhere. Source pickers keep
    // the normal warehouse restrictions.
    if (sourceId) authorize(actor, PERMISSIONS.STOCK_VIEW, warehouseId);
    else authorize(actor, PERMISSIONS.OFFICE_VIEW);
    return successResponse(await getOfficeProducts(repo, warehouseId, !!sourceId));
  } catch (error) {
    if (error instanceof SecurityError) return forbiddenResponse(error.message);
    return mapStockErrorToResponse(error);
  }
}

async function handlePOST(req: NextRequest) {
  try {
    const session = await getAuthSession(req);
    const actor = await createActorFromSession(req, session);
    if (!actor) return unauthorizedResponse();
    const input = OfficeTransferSchema.parse(await req.json().catch(() => ({})));
    authorize(actor, PERMISSIONS.OFFICE_TRANSFER, input.from_warehouse_id);
    const repo = getRepository();
    const { office } = await getOfficeSetup(repo);
    if (!office) throw new StockNotFoundError("ยังไม่มีออฟฟิศที่เปิดใช้งาน");
    authorize(actor, PERMISSIONS.OFFICE_TRANSFER, office.warehouse_id);
    const doc = await transferToOffice(repo, input, { id: actor.id, name: session?.user.name || actor.username, role: actor.role, correlationId: actor.correlationId });
    return successResponse(doc, "เบิกไปออฟฟิศเรียบร้อยแล้ว", 201);
  } catch (error) {
    if (error instanceof SecurityError) return forbiddenResponse(error.message);
    return mapStockErrorToResponse(error);
  }
}

export const POST = withStorageRequest(handlePOST);

export const PUT = withStorageRequest(async (req: NextRequest) => {
  try {
    const actor = await createActorFromSession(req, await getAuthSession(req));
    if (!actor) return unauthorizedResponse();
    authorize(actor, PERMISSIONS.OFFICE_VIEW);
    const repo = getRepository();
    const { office } = await getOfficeSetup(repo);
    if (!office) throw new StockNotFoundError("ยังไม่มีออฟฟิศที่เปิดใช้งาน");
    if (!canAddOfficeStock(actor, office.warehouse_id)) return forbiddenResponse("คุณไม่มีสิทธิ์เพิ่มสต็อกออฟฟิศ");
    const input = OfficeScanSchema.parse(await req.json().catch(() => null));
    return successResponse(await scanOfficeStock(repo, office.warehouse_id, actor, input));
  } catch (error) {
    if (error instanceof SecurityError) return forbiddenResponse(error.message);
    return mapStockErrorToResponse(error);
  }
});

const LocationChangeSchema = z.strictObject({
  product_id: z.string().min(1),
  from_location_id: z.string().min(1),
  to_location_id: z.string().min(1),
  qty: z.number().positive().multipleOf(0.001),
  document_date: z.iso.date(),
  idempotency_key: z.uuid(),
});

export const PATCH = withStorageRequest(async (req: NextRequest) => {
  try {
    const actor = await createActorFromSession(req, await getAuthSession(req));
    if (!actor) return unauthorizedResponse();
    authorize(actor, PERMISSIONS.OFFICE_VIEW);
    const repo = getRepository();
    const { office, locations } = await getOfficeSetup(repo);
    if (!office) throw new StockNotFoundError("ยังไม่มีออฟฟิศที่เปิดใช้งาน");
    authorize(actor, PERMISSIONS.STOCK_MOVE, office.warehouse_id);
    const input = LocationChangeSchema.parse(await req.json().catch(() => null));
    const destination = await resolveOfficeShelf(repo, office.warehouse_id, locations, input.to_location_id);
    const [product, source] = await Promise.all([
      repo.products.findById(input.product_id), repo.locations.findById(input.from_location_id),
    ]);
    if (!product?.active || !hasOfficeInventoryBarcode(product.barcode)) throw new StockValidationError("ไม่พบสินค้าออฟฟิศที่สแกน");
    if (!source?.active || source.warehouse_id !== office.warehouse_id) throw new StockValidationError("ไม่พบตำแหน่งต้นทางในออฟฟิศ");
    const doc = await moveStock({ repo }, {
      ...input, to_location_id: destination.location_id, warehouse_id: office.warehouse_id, product_id: product.product_id,
      from_location_id: source.location_id, user_id: actor.id, role: actor.role,
      reference_no: "OFFICE-LOCATION", note: "", idempotency_key: `office-location-${input.idempotency_key}`,
    });
    return successResponse(doc, "บันทึกตำแหน่งสินค้าออฟฟิศแล้ว");
  } catch (error) {
    if (error instanceof SecurityError) return forbiddenResponse(error.message);
    return mapStockErrorToResponse(error);
  }
});

import { canReviewStockCounts } from "@/lib/stock-count-access";
import { correctCount, correctionCommand } from "@/server/services/count-correction.service";
import { NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, serverErrorResponse, successResponse, unauthorizedResponse, zodErrorResponse } from "@/server/api-response";
import { authorize, createActorFromSession, isAuthorized, PERMISSIONS, SecurityError, type Actor, ForbiddenError } from "@/server/security";
import { query } from "@/server/repositories/postgres/database";
import { getStorageDriver } from "@/server/repositories/storage-driver";
import { withMaintenanceGuard } from "@/server/storage-transaction";
import { countSubmission, findCountProduct, findCountLocation, countReport, submitCount } from "@/server/services/count-round.service";
import { countInvite } from "@/server/services/count-guest.service";
import { CountProblem } from "@/server/services/count-problem";
import { warehouseReference, importCountReference, productComparison, dailyComparison, referenceImport, referenceItems, referenceEdit, editCountReference } from "@/server/services/count-reference.service";
import { withDatabaseTransaction } from "@/server/repositories/postgres/database";

async function handle(req: NextRequest, action: (actor: Actor, reviewer: boolean, canEdit: boolean) => Promise<unknown>) {
  try {
    const actor = await createActorFromSession(req);
    if (!actor) return unauthorizedResponse();
    if (getStorageDriver() !== "postgres") return errorResponse("เมนูตรวจนับต้องใช้ฐานข้อมูล PostgreSQL", 503);
    const [user] = await query<{ email: string; full_name: string; role: Actor["role"] }>("select email, full_name, role from users where active and user_id=$1", [actor.id]);
    if (!user) return unauthorizedResponse();
    const reviewer = canReviewStockCounts(user.email, user.role);
    authorize(actor, reviewer ? PERMISSIONS.STOCK_COUNT_VIEW : PERMISSIONS.STOCK_COUNT);
    return successResponse(await action({ ...actor, username: user.full_name }, reviewer, reviewer && user.role === "ADMIN" && actor.role === "ADMIN"));
  } catch (error) {
    if (error instanceof CountProblem) return errorResponse(error.message, error.status);
    if (error instanceof SecurityError) return errorResponse(error.message, error.statusCode);
    if (error instanceof z.ZodError) return zodErrorResponse(error);
    if (error instanceof SyntaxError) return errorResponse("รูปแบบข้อมูลไม่ถูกต้อง");
    if (error && typeof error === "object" && "code" in error && error.code === "42P01") {
      return errorResponse("ยังไม่ได้ติดตั้งตารางตรวจนับในฐานข้อมูล", 503);
    }
    return serverErrorResponse(error);
  }
}

export function GET(req: NextRequest) {
  return handle(req, async (actor, reviewer, canEdit) => {
    const params = req.nextUrl.searchParams;
    const warehouse = params.get("warehouse");
    const permission = reviewer ? PERMISSIONS.STOCK_COUNT_VIEW : PERMISSIONS.STOCK_COUNT;
    const canManageCounts = reviewer;
    if (params.has("live")) {
      if (!canManageCounts) throw new ForbiddenError();
      const rows = await query<{ warehouse_id: string }>(`with day as (select (now() at time zone 'Asia/Bangkok')::date d)
        select w.warehouse_id, w.warehouse_name, day.d::text date, counts.n > 0 has_counts,
          concat_ws('/',day.d,counts.n,refs.row_no,edits.row_no) revision
        from warehouses w cross join day
        cross join lateral (select count(*) n from stock_count_rounds r join stock_count_entries e using(round_id)
          where r.warehouse_id=w.warehouse_id and e.counted_at >= (day.d::timestamp at time zone 'Asia/Bangkok')
          and e.counted_at < ((day.d+1)::timestamp at time zone 'Asia/Bangkok')) counts
        left join lateral (select max(row_no) row_no from storage_rows join storage_tabs using(tab_id)
          where name='StockCountReferences/' || w.warehouse_id) refs on true
        left join lateral (select max(row_no) row_no from storage_rows join storage_tabs using(tab_id)
          where name='StockCountCorrections/' || w.warehouse_id) edits on true where w.active`);
      return rows.filter(w => isAuthorized(actor, permission, w.warehouse_id));
    }
    if (!warehouse) {
      const rows = await query<{ warehouse_id: string; warehouse_name: string }>("select warehouse_id, warehouse_name from warehouses where active order by warehouse_code");
      return { warehouses: rows.filter(row => isAuthorized(actor, permission, row.warehouse_id)), userId: actor.id, reviewer, canManageCounts, canEdit };
    }
    authorize(actor, permission, warehouse);
    if (params.has("invite")) {
      if (!canManageCounts) throw new ForbiddenError();
      return { path: `/count-entry?warehouse=${warehouse}&invite=${countInvite(warehouse)}` };
    }
    if (params.get("reference") === "items") {
      if (!canEdit) throw new ForbiddenError();
      const file = await warehouseReference(warehouse);
      if (!file) throw new CountProblem("ไม่พบไฟล์เทียบยอดของโกดังนี้", 404);
      return { file, items: await referenceItems(file.id, params.get("referenceProduct") ?? undefined) };
    }
    if (params.has("reference") && canManageCounts) return warehouseReference(warehouse);
    if (params.has("date")) {
      if (!canManageCounts) throw new ForbiddenError();
      const date = z.iso.date().parse(params.get("date"));
      const entries = await countReport(warehouse, date);
      return params.has("comparison") ? dailyComparison(warehouse, date, entries) : entries;
    }
    if (reviewer) throw new ForbiddenError();
    const code = z.string().trim().min(1).max(200);
    if (params.has("compare")) return productComparison(warehouse, code.parse(params.get("compare")));
    if (params.has("product")) return findCountProduct(code.parse(params.get("product")));
    if (params.has("location")) return findCountLocation(warehouse, code.parse(params.get("location")));
    throw new CountProblem("กรุณาเปิดหน้าตรวจนับใหม่", 400);
  });
}

export const POST = withMaintenanceGuard((req: NextRequest) =>
  handle(req, async (actor, reviewer, canEdit) => {
    const body = await req.json();
    if (body?.action === "edit-reference") {
      if (!canEdit) throw new ForbiddenError();
      return editCountReference(referenceEdit.parse(body), actor);
    }
    if (body?.action === "correct" || body?.action === "delete") {
      if (!canEdit) throw new ForbiddenError();
      return correctCount(correctionCommand.parse(body), actor);
    }
    if (reviewer) {
      if (body?.action !== "reference") throw new ForbiddenError();
      const cmd = referenceImport.parse(body);
      authorize(actor, PERMISSIONS.STOCK_COUNT_VIEW, cmd.warehouse);
      return withDatabaseTransaction(() => importCountReference(cmd.warehouse, cmd.name, cmd.rows));
    }
    return submitCount(countSubmission.parse(body), actor);
  }));

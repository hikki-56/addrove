import { z } from "zod";
import { errorResponse, serverErrorResponse, successResponse, zodErrorResponse } from "@/server/api-response";
import { joinGuestCount, currentCountGuest } from "@/server/services/count-guest.service";
import { countCommand, findCountProduct, runCountCommand } from "@/server/services/count-round.service";
import { CountProblem } from "@/server/services/count-problem";
import { withMaintenanceGuard } from "@/server/storage-transaction";

export const POST = withMaintenanceGuard(async (req: Request) => {
  try {
    const body = z.record(z.string(), z.unknown()).parse(await req.json());
    if (body.action === "join") {
      const join = z.object({ warehouse: z.string(), invite: z.string().max(100), name: z.string().trim().min(1).max(80) }).parse(body);
      return successResponse(await joinGuestCount(join.warehouse, join.invite, join.name));
    }
    const identity = await currentCountGuest(req.headers.get("x-count-session") ?? "");
    if (body.action === "product") {
      return successResponse(await findCountProduct(z.string().trim().min(1).max(200).parse(body.product)));
    }
    if (body.action !== "scan") return errorResponse("รายการนี้ไม่อยู่ในงานตรวจนับ", 403);
    const command = countCommand.parse({ ...body, warehouse: identity.warehouse, round: identity.round });
    const saved = await runCountCommand(command, {
      id: "guest-" + identity.id, username: identity.name, role: "WAREHOUSE_STAFF",
      warehouseAccess: identity.warehouse, correlationId: identity.id,
    });
    return successResponse(saved);
  } catch (error) {
    if (error instanceof CountProblem) return errorResponse(error.message, error.status);
    if (error instanceof z.ZodError) return zodErrorResponse(error);
    if (error instanceof SyntaxError) return errorResponse("รูปแบบข้อมูลไม่ถูกต้อง");
    return serverErrorResponse(error);
  }
});

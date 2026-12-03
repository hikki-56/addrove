import type { NextRequest } from "next/server";
import { EditTransferSchema } from "@/types/api";
import { getAuthSession } from "@/server/auth-session";
import { createActorFromSession } from "@/server/security";
import { getRepository } from "@/server/repositories";
import { editPendingTransfer, mapStockErrorToResponse } from "@/server/services/stock";
import { withStorageRequest } from "@/server/storage-transaction";
import { forbiddenResponse, successResponse, unauthorizedResponse, zodErrorResponse } from "@/server/api-response";

export const PATCH = withStorageRequest(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const actor = await createActorFromSession(req, await getAuthSession(req));
    if (!actor) return unauthorizedResponse();
    if (actor.role !== "ADMIN") return forbiddenResponse();
    const body = EditTransferSchema.safeParse(await req.json().catch(() => null));
    if (!body.success) return zodErrorResponse(body.error);
    const doc = await editPendingTransfer({ repo: getRepository() }, (await params).id, body.data, actor);
    return successResponse(doc, "บันทึกใบเบิกแล้ว");
  } catch (error) {
    return mapStockErrorToResponse(error);
  }
});

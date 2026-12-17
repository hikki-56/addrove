import type { NextRequest } from "next/server";
import { successResponse } from "@/server/api-response";
import { searchReportMaterials } from "@/server/production/production-material.service";
import { guardProductionRoute, PERMISSIONS, productionErrorResponse } from "@/server/production/production-route-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ job_no: string }> }) {
  try {
    const guard = await guardProductionRoute(req, PERMISSIONS.PRODUCTION_REPORT);
    if (!guard.ok) return guard.response;
    const { job_no } = await params;
    return successResponse(await searchReportMaterials(job_no, req.nextUrl.searchParams.get("q") || ""));
  } catch (error) {
    return productionErrorResponse(error);
  }
}

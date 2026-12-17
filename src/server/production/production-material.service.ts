import { query } from "@/server/repositories/postgres/database";
import { getStorageDriver } from "@/server/repositories/storage-driver";
import { getReservedEntries } from "@/server/services/outbound/stock-reservation.service";
import type { IStockRepository } from "@/server/repositories/interfaces";
import type { Document } from "@/types/models";
import type { ProductionJob, ProductionReport } from "@/types/production";
import type { ExtraMaterialActual, ProductionBomSelection, ProductionCapacity, ProductionMaterialActual, ProductionMaterialPlan, ReportMaterialOption } from "@/types/production-bom";
import { previewProductionBom, isValidProductionStockQuantity, productionMainCapacity } from "@/lib/production-bom";
import { listProductionBoms } from "@/server/production/production-bom.service";
import { ProductionError } from "@/server/production/production-error";
import { getProductionMaterialWarehouseId, scopeProductionMaterials } from "@/server/production/production-warehouse";
import { availableMaterialSources, pickupLocationIds, readMaterialStockLocations, resolveMaterialSources } from "./production-material-sources.service";

const round = (n: number) => Math.round(n * 1000) / 1000;
const enabled = () => getStorageDriver() === "postgres";

export async function attachMaterialPlans(jobs: ProductionJob[]): Promise<void> {
  if (!enabled() || !jobs.length) return;
  const warehouseId = await getProductionMaterialWarehouseId();
  const rows = await query(`SELECT p.*,c.job_no AS backorder_job_no FROM production_material_plans p
    LEFT JOIN (SELECT child.* FROM production_material_plans child JOIN production_jobs j ON j.job_no=child.job_no WHERE j.deleted_at IS NULL AND j.status<>'CANCELLED') c ON c.parent_job_no=p.job_no
    WHERE p.job_no=ANY($1::text[])`, [jobs.map(j => j.job_no)]);
  for (const j of jobs) {
    const p = rows.find(p => p.job_no === j.job_no);
    if (p) j.material_plan = { snapshot: scopeProductionMaterials(p.snapshot, warehouseId), selection: p.selection, parent_job_no: p.parent_job_no || undefined, backorder_job_no: p.backorder_job_no || undefined };
  }
  const productIds = [...new Set(jobs.flatMap(j => j.material_plan?.snapshot.items.map(i => i.product_id) || []))];
  if (!productIds.length) return;
  const locations = await readMaterialStockLocations(productIds, jobs.flatMap(j => [...Object.values(j.material_plan?.selection.material_locations || {}), ...Object.values(j.material_plan?.selection.material_extra_locations || {}).flat()]));
  for (const j of jobs) {
    if (!j.material_plan) continue;
    const materials = new Set(j.material_plan.snapshot.items.map(i => i.product_id));
    j.material_plan.stock_locations = locations.filter(l => materials.has(l.product_id));
  }
}

export async function getMaterialPlan(jobNo: string): Promise<ProductionMaterialPlan | null> {
  if (!enabled()) return null;
  const [p] = await query("SELECT * FROM production_material_plans WHERE job_no=$1", [jobNo]);
  return p ? { snapshot: scopeProductionMaterials(p.snapshot, await getProductionMaterialWarehouseId()), selection: p.selection, parent_job_no: p.parent_job_no || undefined } : null;
}

export async function saveMaterialPlan(job: Pick<ProductionJob, "job_no" | "product_id" | "target_qty">, selection?: ProductionBomSelection): Promise<ProductionMaterialPlan | null> {
  if (!enabled()) return null;
  if (!selection) return getMaterialPlan(job.job_no);
  const formula = (await listProductionBoms(job.product_id)).find(f => f.bom_id === selection.bom_id);
  if (!formula) throw new ProductionError("ไม่พบสูตรที่เปิดใช้งานสำหรับสินค้าที่เลือก");
  if (selection.revision && selection.revision !== formula.revision) throw new ProductionError("สูตรเปลี่ยนหลังจากเปิดฟอร์ม กรุณาโหลดสูตรใหม่ก่อนบันทึก", 409);
  const preview = previewProductionBom(formula, job.target_qty, selection);
  if (preview.issues.length) throw new ProductionError(preview.issues.join(" · "));
  const resolvedSelection = await resolveMaterialSources(formula, selection);
  await query(`INSERT INTO production_material_plans(job_no,snapshot,selection) VALUES($1,$2::jsonb,$3::jsonb)
    ON CONFLICT(job_no) DO UPDATE SET snapshot=excluded.snapshot,selection=excluded.selection`, [job.job_no, JSON.stringify(formula), JSON.stringify(resolvedSelection)]);
  return { snapshot: formula, selection: resolvedSelection };
}

export async function cloneMaterialPlan(parentNo: string, childNo: string, reportId: string): Promise<void> {
  await query(`INSERT INTO production_material_plans(job_no,snapshot,selection,parent_job_no,backorder_report_id)
    SELECT $2,snapshot,selection,job_no,$3 FROM production_material_plans WHERE job_no=$1`, [parentNo, childNo, reportId]);
}

export async function releaseMaterialReservations(jobNo: string): Promise<void> {
  if (enabled()) await query("DELETE FROM production_material_reservations WHERE job_no=$1", [jobNo]);
}

async function availableStock(repo: IStockRepository, productId: string, warehouseId: string, excludeJob: string): Promise<number> {
  const [row] = await query(`SELECT
    coalesce((SELECT sum(s.quantity) FROM stock_summary s JOIN locations l USING(location_id) WHERE s.product_id=$1 AND s.warehouse_id=$2 AND l.active),0)
    -coalesce((SELECT sum(quantity) FROM production_material_reservations WHERE product_id=$1 AND warehouse_id=$2 AND job_no<>$3),0) AS available`, [productId, warehouseId, excludeJob]);
  // Outbound reservations are warehouse-wide; subtract conservatively from this source.
  const outbound = (await getReservedEntries(repo)).filter(e => e.product_id === productId).reduce((n, e) => n + e.qty, 0);
  return round(Number(row.available) - outbound);
}

export async function reserveJobMaterials(repo: IStockRepository, job: Pick<ProductionJob, "job_no" | "remaining_qty">, strict = true): Promise<void> {
  if (!enabled()) return;
  const p = await getMaterialPlan(job.job_no);
  if (!p) throw new ProductionError(`${job.job_no}: กรุณาเปิดแก้ไขงาน ระบบจะจับคู่สูตรจากสินค้าให้อัตโนมัติ แล้วตรวจวัตถุดิบและระบุอัตราแปลงหน่วยที่ยังขาดก่อนส่งผลิต`);
  await releaseMaterialReservations(job.job_no);
  if (job.remaining_qty <= 0) return;
  if (strict && p.selection.material_locations && p.snapshot.items.some(i => !p.selection.material_locations?.[String(i.item_id)])) {
    p.selection = await resolveMaterialSources(p.snapshot, p.selection);
    await query("UPDATE production_material_plans SET selection=$2::jsonb WHERE job_no=$1", [job.job_no, JSON.stringify(p.selection)]);
  }
  const preview = previewProductionBom(p.snapshot, job.remaining_qty, p.selection);
  if (preview.issues.length) throw new ProductionError(preview.issues.join(" · "));
  const totals = new Map<string, { product_id: string; warehouse_id: string; qty: number; sku: string }>();
  for (const i of preview.materials) {
    const key = i.product_id + "\0" + i.warehouse_id;
    const old = totals.get(key);
    totals.set(key, { product_id: i.product_id, warehouse_id: i.warehouse_id, qty: round((old?.qty || 0) + i.stock_qty!), sku: i.sku });
  }
  const sourceLimits = await materialSourceLimits(repo, preview.materials.map(i => ({ ...i, quantity: i.stock_qty! })), p.selection, job.job_no, strict);
  for (const i of totals.values()) {
    const available = Math.max(0, Math.floor((Math.min(await availableStock(repo, i.product_id, i.warehouse_id, job.job_no), i.qty * (sourceLimits.get(i.product_id) ?? 1)) + 1e-8) * 1000) / 1000);
    if (strict && available < i.qty) throw new ProductionError(`${i.sku}: วัตถุดิบพร้อมใช้ ${available} ต้องการ ${i.qty} ยังขาด ${round(i.qty - available)}`);
    await query("INSERT INTO production_material_reservations(job_no,product_id,warehouse_id,quantity) VALUES($1,$2,$3,$4)", [job.job_no, i.product_id, i.warehouse_id, Math.min(available, i.qty)]);
  }
}

/** Chosen pickup points are binding: never substitute an unselected shelf silently. */
async function materialSourceLimits(repo: IStockRepository, items: Array<{ item_id: number; product_id: string; sku: string; quantity: number }>, selection: ProductionBomSelection, jobNo: string, strict: boolean) {
  const demands = new Map<string, { product_id: string; location_ids: string[]; sku: string; quantity: number }>();
  for (const item of items) {
    const locationIds = pickupLocationIds(selection, item.item_id);
    if (!locationIds.length || item.quantity <= 0) continue;
    const key = JSON.stringify([item.product_id, locationIds]), previous = demands.get(key);
    demands.set(key, { product_id: item.product_id, location_ids: locationIds, sku: item.sku, quantity: round((previous?.quantity || 0) + item.quantity) });
  }
  const limits = new Map<string, number>();
  if (!demands.size) return limits;
  const sources = await availableMaterialSources(repo, [...new Set(items.map(i => i.product_id))], jobNo, [...demands.values()].flatMap(d => d.location_ids));
  const taken = new Map<string, number>();
  for (const demand of [...demands.values()].sort((a, b) => a.location_ids.length - b.location_ids.length)) {
    let available = 0, needed = demand.quantity;
    for (const id of demand.location_ids) {
      const key = `${demand.product_id}\0${id}`, used = taken.get(key) || 0;
      const free = Math.max(0, round((sources.find(l => l.product_id === demand.product_id && l.location_id === id)?.available || 0) - used));
      const take = Math.min(free, needed);
      taken.set(key, round(used + take));
      needed = round(needed - take);
      available = round(available + free);
    }
    const names = demand.location_ids.map(id => sources.find(l => l.product_id === demand.product_id && l.location_id === id)?.location_code || id).join(" + ");
    if (strict && available < demand.quantity) throw new ProductionError(`${demand.sku}: จุดรับ ${names} พร้อมใช้ ${available} ต้องการ ${demand.quantity} · ยังขาด ${round(demand.quantity - available)}`);
    limits.set(demand.product_id, Math.min(limits.get(demand.product_id) ?? 1, available / demand.quantity));
  }
  return limits;
}

export async function listProductionCapacities(repo: IStockRepository, excludeJob = ""): Promise<ProductionCapacity[]> {
  if (!enabled()) return [];
  const formulas = await listProductionBoms();
  const warehouseId = await getProductionMaterialWarehouseId();
  const [stocks, reservations, outbound, saved] = await Promise.all([
    query("SELECT s.product_id,sum(s.quantity) AS quantity FROM stock_summary s JOIN locations l USING(location_id) WHERE s.warehouse_id=$1 AND l.active GROUP BY s.product_id", [warehouseId]),
    query("SELECT product_id,sum(quantity) AS quantity FROM production_material_reservations WHERE warehouse_id=$1 AND job_no<>$2 GROUP BY product_id", [warehouseId, excludeJob]),
    getReservedEntries(repo),
    excludeJob ? getMaterialPlan(excludeJob) : Promise.resolve(null),
  ]);
  const available = new Map<string, number>(stocks.map(i => [String(i.product_id), Number(i.quantity)]));
  for (const i of reservations) available.set(String(i.product_id), (available.get(String(i.product_id)) || 0) - Number(i.quantity));
  for (const i of outbound) available.set(i.product_id, (available.get(i.product_id) || 0) - i.qty);
  const products = new Map<string, ProductionCapacity>();
  for (const formula of formulas) {
    if (products.has(formula.product_id)) continue;
    const matching = saved?.snapshot.bom_id === formula.bom_id ? saved : null;
    products.set(formula.product_id, { product_id: formula.product_id, bom_id: formula.bom_id, unit: matching?.snapshot.unit || formula.unit,
      quantity: productionMainCapacity(matching?.snapshot || formula, matching?.selection || {}, (id, wh) => wh === warehouseId ? available.get(id) || 0 : 0),
      ...(!formula.items.length ? { issue: "มีสูตร · ยังไม่มีวัตถุดิบ" } : formula.items.some(i => !i.product_id) ? { issue: "มีสูตร · วัตถุดิบยังจับคู่ไม่ครบ" } : {}),
    });
  }
  return [...products.values()];
}

export async function previewMaterialAvailability(repo: IStockRepository, productId: string, targetQty: number, selection: ProductionBomSelection, excludeJob = "") {
  const formula = (await listProductionBoms(productId)).find(f => f.bom_id === selection.bom_id);
  if (!formula) throw new ProductionError("ไม่พบสูตรสำหรับสินค้านี้");
  const preview = previewProductionBom(formula, targetQty, selection);
  for (const i of preview.materials) {
    const [onhand] = await query("SELECT coalesce(sum(s.quantity),0) AS qty FROM stock_summary s JOIN locations l USING(location_id) WHERE s.product_id=$1 AND s.warehouse_id=$2 AND l.active", [i.product_id, i.warehouse_id]);
    i.on_hand = Number(onhand.qty);
    i.available = Math.max(0, await availableStock(repo, i.product_id, i.warehouse_id, excludeJob));
    i.reserved = round(i.on_hand - i.available);
    i.shortage = i.stock_qty === null ? undefined : Math.max(0, round(i.stock_qty - i.available));
  }
  preview.main_capacity = productionMainCapacity(formula, selection, (id, wh) => preview.materials.find(i => i.product_id === id && i.warehouse_id === wh)?.available || 0);
  return preview;
}

export async function assertMaterialReplay(jobNo: string, reportId: string, request: unknown): Promise<void> {
  if (!enabled()) return;
  const [row] = await query("SELECT request=$2::jsonb AS same FROM production_material_reports WHERE report_id=$1", [reportId, JSON.stringify(request)]);
  if (row && !row.same) throw new ProductionError("รหัสยืนยันนี้ใช้กับข้อมูลรายงานอื่นแล้ว กรุณาส่งรายการใหม่", 409);
  const plan = await getMaterialPlan(jobNo);
  if (plan && !row) throw new ProductionError("ไม่พบรายละเอียดวัตถุดิบของรายงาน กรุณาตรวจสอบก่อนยืนยันซ้ำ", 409);
}

export interface MaterialReportInput {
  daily_close?: boolean;
  materials?: ProductionMaterialActual[];
  extra_materials?: ExtraMaterialActual[];
  receipt_location_id?: string;
  receipt_locations?: Array<{ location_id: string; qty: number }>;
  material_reason?: string;
}

export async function searchReportMaterials(jobNo: string, term: string) {
  const plan = await getMaterialPlan(jobNo);
  if (!plan) throw new ProductionError("ไม่พบแผนวัตถุดิบของงานนี้", 404);
  const excluded = [plan.snapshot.product_id, ...plan.snapshot.items.map(i => i.product_id)];
  const rows = await query<ReportMaterialOption>(`SELECT p.product_id,p.sku,p.product_name AS name,p.base_unit AS stock_unit,
      l.location_id,coalesce(nullif(l.location_code,''),l.location_name,l.location_id) AS location_code,s.quantity
    FROM stock_summary s JOIN products p USING(product_id) JOIN locations l USING(location_id)
    WHERE s.warehouse_id=$1 AND l.warehouse_id=$1 AND l.active AND p.active AND s.quantity>0
      AND NOT (p.product_id=ANY($2::text[]))
      AND strpos(lower(concat_ws(' ',p.sku,p.product_name,p.barcode)),lower($3))>0
    ORDER BY (p.sku=$3 OR p.barcode=$3) DESC NULLS LAST,p.sku,l.location_code LIMIT 30`,
    [plan.snapshot.items[0]?.warehouse_id, excluded, term.trim()]);
  return rows.map(row => ({ ...row, quantity: Number(row.quantity) }));
}

export async function postMaterialReport(repo: IStockRepository, job: ProductionJob, report: ProductionReport, input: MaterialReportInput, request: unknown, actorId: string): Promise<Document> {
  const plan = await getMaterialPlan(job.job_no);
  if (!plan) throw new ProductionError("งานนี้ยังไม่มีสูตรวัตถุดิบ กรุณาให้ Admin ผูกสูตรก่อนรายงานผล");
  if (!isValidProductionStockQuantity(report.good_qty, plan.snapshot.unit) || !isValidProductionStockQuantity(report.defect_qty, plan.snapshot.unit)) throw new ProductionError(`จำนวนสินค้าดีและสินค้าที่เสียไม่ถูกต้องตามหน่วย ${plan.snapshot.unit}`);
  // The job already includes this report's good output, computed under the job lock.
  const canEdit = input.daily_close && job.over_qty > 0 && report.good_qty > 0;
  const extras = input.extra_materials || [];
  if (extras.length && !canEdit) throw new ProductionError("เพิ่มวัตถุดิบได้เมื่อผลิตดีเกินเป้าเท่านั้น");
  const preview = previewProductionBom(plan.snapshot, report.good_qty, plan.selection, { allowZero: true, editableUsage: canEdit });
  // A close-only report consumes no default materials, but still validates the frozen units.
  if (preview.issues.length) throw new ProductionError(preview.issues.join(" · "));
  const actual = input.materials || [];
  if (actual.length !== plan.snapshot.items.length || new Set(actual.map(i => i.item_id)).size !== actual.length) throw new ProductionError("กรุณาระบุยอดใช้จริงและของเสียให้ครบทุกวัตถุดิบ ห้ามมีรายการซ้ำ");
  if (input.daily_close && report.defect_qty > 0 && ![...actual, ...extras].some(i => i.scrap_qty > 0)) throw new ProductionError("กรุณาระบุรหัสวัตถุดิบที่เสียและจำนวนที่เสียจริง");
  const registry = await query<{ product_id: string; sku: string; product_name: string; base_unit: string; active: boolean }>(
    "SELECT product_id,sku,product_name,base_unit,active FROM products WHERE product_id=ANY($1::text[])",
    [[job.product_id, ...preview.materials.map(i => i.product_id), ...extras.map(i => i.product_id)]]);
  const selection = { ...plan.selection, material_locations: { ...plan.selection.material_locations } };
  const seen = new Set([job.product_id, ...preview.materials.map(i => i.product_id)]);
  const added = extras.map((a, index) => {
    if (seen.has(a.product_id)) throw new ProductionError("ห้ามเพิ่มวัตถุดิบซ้ำหรือใช้สินค้าที่กำลังผลิต");
    seen.add(a.product_id);
    const product = registry.find(p => p.product_id === a.product_id);
    if (!product?.active || product.base_unit !== a.stock_unit || !a.location_id.trim()) throw new ProductionError("ตรวจสอบวัตถุดิบที่เพิ่ม หน่วย และจุดรับอีกครั้ง");
    if (a.used_qty + a.scrap_qty <= 0) throw new ProductionError(`${product.sku}: ระบุจำนวนวัตถุดิบที่เพิ่ม`);
    // Report-local IDs cannot overlap positive recipe IDs or change the saved pickup points.
    const item_id = -(index + 1);
    selection.material_locations[String(item_id)] = a.location_id;
    return { ...a, item_id, sku: product.sku, name: product.product_name, warehouse_id: plan.snapshot.items[0].warehouse_id,
      expected_qty: 0, total_qty: round(a.used_qty + a.scrap_qty) };
  });
  const planned = preview.materials.map(i => {
    const a = actual.find(a => a.item_id === i.item_id);
    if (!a) throw new ProductionError(`${i.sku}: กรุณาระบุยอดใช้จริง`);
    const expected = report.good_qty > 0 ? i.stock_qty! : 0;
    if (input.daily_close && !canEdit && a.used_qty !== expected) throw new ProductionError(`${i.sku}: ยอดใช้ผลิตสินค้าดีต้องตรงตามสูตรของจำนวนผลิตดีจริง`);
    return { ...i, ...a, expected_qty: expected, total_qty: round(a.used_qty + a.scrap_qty) };
  });
  for (const i of [...planned, ...added]) {
    if (!isValidProductionStockQuantity(i.used_qty, i.stock_unit) || !isValidProductionStockQuantity(i.scrap_qty, i.stock_unit)) throw new ProductionError(`${i.sku}: จำนวนใช้จริงหรือของเสียไม่ถูกต้องตามหน่วยสต็อก`);
    if (i.scrap_qty > 0 && !i.scrap_cause.trim()) throw new ProductionError(`${i.sku}: มีวัตถุดิบเสียต้องระบุสาเหตุ`);
  }
  if ((added.length || planned.some(i => i.used_qty !== i.expected_qty)) && !input.material_reason?.trim()) throw new ProductionError("ยอดใช้จริงต่างจากสูตร ต้องระบุเหตุผล");
  // Keep all recipe IDs in the replay request. Removed lines have zero usage and zero scrap.
  const details = canEdit ? [...planned.filter(i => i.total_qty > 0), ...added] : planned;
  if (canEdit && !details.some(i => i.used_qty > 0)) throw new ProductionError("กรุณาระบุวัตถุดิบที่ใช้ผลิตอย่างน้อย 1 รายการ");
  for (const i of details) if (!registry.some(p => p.product_id === i.product_id && p.active && p.base_unit === i.stock_unit)) throw new ProductionError(`${i.sku}: หน่วยหรือสถานะวัตถุดิบเปลี่ยนหลังวางแผน กรุณาตรวจสอบ`);
  if (!registry.some(p => p.product_id === job.product_id && p.active && p.base_unit === plan.snapshot.stock_unit)) throw new ProductionError("หน่วยหรือสถานะสินค้าสำเร็จรูปเปลี่ยนหลังวางแผน");
  const warehouses = await repo.warehouses.findAll();
  const receiveWarehouse2 = warehouses.find(w => w.active && (w.warehouse_name === "โกดัง2" || /^wh-0?2$/.test(w.warehouse_id)));
  const officeWarehouse = warehouses.find(w => w.active && (/^wh-0?6$/i.test(w.warehouse_id) || /^wh-?0?6$/i.test(w.warehouse_code)));
  const receiveWarehouseIds = [receiveWarehouse2?.warehouse_id, officeWarehouse?.warehouse_id].filter((id): id is string => !!id);
  if (!receiveWarehouse2) throw new ProductionError("ไม่พบคลังรับสินค้าสำเร็จรูปโกดัง 2");
  const receiptLines = (input.receipt_locations && input.receipt_locations.length
    ? input.receipt_locations
    : (input.receipt_location_id && report.good_qty > 0 ? [{ location_id: input.receipt_location_id, qty: report.good_qty }] : []));
  if (report.good_qty > 0 && !receiptLines.length) throw new ProductionError("กรุณาเลือกตำแหน่งเก็บสินค้าดีที่เป็นโกดัง 2 หรือออฟฟิศ");
  if (report.good_qty > 0 && round(receiptLines.reduce((total, line) => total + line.qty, 0)) !== round(report.good_qty)) {
    throw new ProductionError("รวมจำนวนที่เก็บต้องเท่ากับยอดผลิตดี");
  }
  const resolvedReceipts: Array<{ location_id: string; warehouse_id: string; qty: number }> = [];
  const seenReceipts = new Set<string>();
  for (const line of receiptLines) {
    const [location] = await query<{ location_id: string; warehouse_id: string }>("SELECT location_id,warehouse_id FROM locations WHERE warehouse_id=ANY($1::text[]) AND active AND (location_id=$2 OR location_code=$2)", [receiveWarehouseIds, line.location_id || ""]);
    if (!location) throw new ProductionError("กรุณาเลือกตำแหน่งเก็บสินค้าดีที่เป็นโกดัง 2 หรือออฟฟิศ");
    if (seenReceipts.has(location.location_id)) throw new ProductionError("เลือกที่เก็บไม่ให้ซ้ำ");
    seenReceipts.add(location.location_id);
    resolvedReceipts.push({ ...location, qty: line.qty });
  }
  const location = resolvedReceipts[0];
  const totals = new Map<string, { qty: number; product_id: string; warehouse_id: string; sku: string }>();
  for (const i of details) {
    const key = i.product_id + "\0" + i.warehouse_id, old = totals.get(key);
    totals.set(key, { qty: round((old?.qty || 0) + i.total_qty), product_id: i.product_id, warehouse_id: i.warehouse_id, sku: i.sku });
  }
  for (const i of totals.values()) if (i.qty > await availableStock(repo, i.product_id, i.warehouse_id, job.job_no)) throw new ProductionError(`${i.sku}: วัตถุดิบไม่พอหรือถูกจองให้งานอื่นแล้ว`);
  await materialSourceLimits(repo, details.map(i => ({ ...i, quantity: i.total_qty })), selection, job.job_no, true);
  // Convert this job's reservation into actual usage inside the caller's writer
  // transaction. Other jobs remain protected; rollback restores this reservation.
  await releaseMaterialReservations(job.job_no);
  const doc: Document = { document_id: `doc-${report.report_id}`, document_no: `${job.job_no}-R${report.report_no}`, document_type: report.good_qty > 0 ? "RECEIVE" : "ISSUE", reference_no: job.job_no,
    document_date: report.reported_at.slice(0, 10), status: "POSTED", note: JSON.stringify({ kind: "PRODUCTION_RESULT", job_no: job.job_no, report_id: report.report_id, bom_id: plan.snapshot.bom_id }), created_by: actorId, created_at: report.reported_at };
  await repo.documents.create(doc);
  // Single-shelf items first, so a multi-shelf item cannot drain their only source.
  const sourceCount = (itemId: number) => pickupLocationIds(selection, itemId).length;
  for (const i of [...details].sort((a, b) => sourceCount(a.item_id) - sourceCount(b.item_id))) {
    if (i.total_qty === 0) continue;
    const sourceIds = pickupLocationIds(selection, i.item_id);
    if (!sourceIds.length && !repo.stockSummary.allocateTransferSources) throw new ProductionError("ระบบจัดสรรวัตถุดิบจากตำแหน่งเก็บยังไม่พร้อม");
    let allocations: Array<{ location_id: string; qty: number }>;
    if (sourceIds.length > 1) {
      const sources = await availableMaterialSources(repo, [i.product_id], job.job_no, sourceIds);
      allocations = [];
      let needed = i.total_qty;
      for (const id of sourceIds) {
        const take = Math.min(sources.find(l => l.location_id === id)?.available || 0, needed);
        if (take <= 0) continue;
        allocations.push({ location_id: id, qty: take });
        needed = round(needed - take);
      }
      if (needed > 0) throw new ProductionError(`${i.sku}: จุดรับที่เลือกไว้พร้อมใช้ไม่พอ ยังขาด ${needed}`);
    } else {
      allocations = sourceIds.length ? [{ location_id: sourceIds[0], qty: i.total_qty }] : await repo.stockSummary.allocateTransferSources!(i.product_id, i.warehouse_id, i.total_qty, "");
    }
    await repo.stockSummary.applyChanges(allocations.map(a => ({ productId: i.product_id, warehouseId: i.warehouse_id, locationId: a.location_id, delta: -a.qty })));
    await repo.movements.batchCreate(allocations.map(a => ({ document_id: doc.document_id, product_id: i.product_id, warehouse_id: i.warehouse_id, location_id: a.location_id, qty_change: -a.qty, movement_type: "ISSUE", idempotency_key: `mfg-${report.report_id}-${i.item_id}-${a.location_id}`, created_by: actorId })));
  }
  if (resolvedReceipts.length && report.good_qty > 0) {
    const factor = preview.fg_factor!;
    const totalStock = round(report.good_qty * factor);
    let posted = 0;
    const changes = [];
    const movements = [];
    for (let i = 0; i < resolvedReceipts.length; i++) {
      const loc = resolvedReceipts[i];
      const qty = i === resolvedReceipts.length - 1 ? round(totalStock - posted) : round(loc.qty * factor);
      posted = round(posted + qty);
      const warehouse = warehouses.find(w => w.warehouse_id === loc.warehouse_id) || receiveWarehouse2;
      changes.push({ productId: job.product_id, warehouseId: warehouse.warehouse_id, locationId: loc.location_id, delta: qty });
      movements.push({
        document_id: doc.document_id,
        product_id: job.product_id,
        warehouse_id: warehouse.warehouse_id,
        location_id: loc.location_id,
        qty_change: qty,
        movement_type: "RECEIVE" as const,
        idempotency_key: resolvedReceipts.length === 1 ? `mfg-${report.report_id}-good` : `mfg-${report.report_id}-good-${loc.location_id}`,
        created_by: actorId,
      });
    }
    await repo.stockSummary.applyChanges(changes);
    await repo.movements.batchCreate(movements);
  }
  await query("INSERT INTO production_material_reports(report_id,receipt_location_id,materials,request,reason) VALUES($1,$2,$3::jsonb,$4::jsonb,$5)", [report.report_id, location?.location_id || null, JSON.stringify(details), JSON.stringify(request), input.material_reason || ""]);
  return doc;
}

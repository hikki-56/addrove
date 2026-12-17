// Zod schemas ระบบสั่งผลิตและรายงานผลผลิต — ข้อความ error ภาษาไทยทุก constraint
import { z } from "zod";
import { PRODUCTION_TABLES } from "@/types/production";

/** จำนวน ≥ 0 รับทศนิยมได้ไม่เกิน 2 ตำแหน่ง (ตามหน่วยสินค้า ยังไม่มีรายการหน่วยจำนวนเต็ม-only) */
const qty = z.coerce
  .number({ message: "กรุณากรอกจำนวนเป็นตัวเลข" })
  .min(0, "จำนวนห้ามติดลบ")
  .refine((v) => Number.isFinite(v) && Math.abs(Math.round(v * 100) - v * 100) < 1e-7, "รับทศนิยมได้ไม่เกิน 2 ตำแหน่ง");

export const productionBomSelectionSchema = z.object({
  bom_id: z.string().trim().min(1),
  fg_factor: z.number().positive().finite().optional(),
  material_factors: z.record(z.string(), z.number().positive().finite()).optional(),
  material_roles: z.record(z.string(), z.union([z.literal(0), z.literal(1)])).optional(),
  material_locations: z.record(z.string().regex(/^[1-9]\d*$/), z.string().trim().min(1).max(100)).optional(),
  material_extra_locations: z.record(z.string().regex(/^[1-9]\d*$/), z.array(z.string().trim().min(1).max(100)).max(20)).optional(),
  revision: z.string().optional(),
  all_materials_confirmed: z.boolean().optional(),
});

const tableNo = z.coerce
  .number({ message: "กรุณาเลือกโต๊ะผลิต" })
  .int("โต๊ะผลิตต้องเป็นจำนวนเต็ม")
  .refine((v) => PRODUCTION_TABLES.includes(v), "โต๊ะผลิตต้องอยู่ระหว่าง 1–5");

export const createProductionJobSchema = z.object({
  production_date: z
    .string({ message: "กรุณาระบุวันที่ผลิต" })
    .regex(/^\d{4}-\d{2}-\d{2}$/, "วันที่ผลิตต้องอยู่ในรูปแบบ YYYY-MM-DD"),
  table_no: tableNo,
  product_id: z.string({ message: "กรุณาเลือกสินค้า" }).trim().min(1, "กรุณาเลือกสินค้า"),
  target_qty: qty.refine((v) => v > 0, "จำนวนเป้าหมายต้องมากกว่า 0"),
  priority: z.enum(["NORMAL", "URGENT", "CRITICAL"]).default("NORMAL"),
  note: z.string().trim().max(500, "หมายเหตุยาวเกินไป (สูงสุด 500 ตัวอักษร)").optional().default(""),
  location: z.string().trim().max(50, "ตำแหน่งเก็บยาวเกินไป").optional().default(""),
  bom: productionBomSelectionSchema.optional(),
});

export const createProductionJobsSchema = z.object({
  jobs: z.array(createProductionJobSchema).min(1, "กรุณาระบุรายการงานอย่างน้อย 1 งาน"),
});

export const updateProductionJobSchema = z.object({
  /** optimistic concurrency — ต้องตรงกับ updated_at ปัจจุบันของงาน */
  updated_at: z.string({ message: "ข้อมูลงานไม่เป็นปัจจุบัน กรุณารีเฟรชแล้วลองใหม่" }),
  production_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "วันที่ผลิตต้องอยู่ในรูปแบบ YYYY-MM-DD")
    .optional(),
  table_no: tableNo.optional(),
  product_id: z.string().trim().min(1, "กรุณาเลือกสินค้า").optional(),
  target_qty: qty.refine((v) => v > 0, "จำนวนเป้าหมายต้องมากกว่า 0").optional(),
  priority: z.enum(["NORMAL", "URGENT", "CRITICAL"]).optional(),
  note: z.string().trim().max(500, "หมายเหตุยาวเกินไป (สูงสุด 500 ตัวอักษร)").optional(),
  location: z.string().trim().max(50, "ตำแหน่งเก็บยาวเกินไป").optional(),
  bom: productionBomSelectionSchema.optional(),
  /** บังคับเมื่อแก้งานที่ส่งแล้ว/เริ่มผลิตแล้ว */
  reason: z.string().trim().max(500, "เหตุผลยาวเกินไป (สูงสุด 500 ตัวอักษร)").optional().default(""),
});

export const submitProductionJobsSchema = z.object({
  job_nos: z.array(z.string().trim().min(1)).min(1, "กรุณาเลือกงานที่ต้องการส่งอย่างน้อย 1 งาน"),
});

const materialUsageSchema = z.object({
  used_qty: z.number().nonnegative().finite(),
  scrap_qty: z.number().nonnegative().finite(),
  scrap_cause: z.string().trim().max(500),
});

export const reportProductionSchema = z.object({
  daily_close: z.boolean().optional(),
  receipt_location_id: z.string().trim().max(100).optional(),
  receipt_locations: z.array(z.object({
    location_id: z.string().trim().min(1, "กรุณาเลือกที่เก็บสินค้า").max(100),
    qty: qty.refine((v) => v > 0, "จำนวนที่เก็บต้องมากกว่า 0"),
  })).optional(),
  material_reason: z.string().trim().max(500).optional(),
  create_backorder: z.boolean().optional(),
  materials: z.array(materialUsageSchema.extend({
    item_id: z.number().int().positive(),
  })).optional(),
  extra_materials: z.array(materialUsageSchema.extend({
    product_id: z.string().trim().min(1),
    location_id: z.string().trim().min(1),
    stock_unit: z.string().trim().min(1),
  })).optional(),
  good_qty: qty,
  defect_qty: qty,
  defect_cause: z.string().trim().max(500).optional().default(""),
  note: z.string().trim().max(500).optional().default(""),
  photo_url: z.string().trim().max(1000).optional().default(""),
  report_kind: z.enum(["PARTIAL", "FINAL"], { message: "กรุณาเลือกรายงานบางส่วนหรือจบงาน" }),
  /** บังคับเมื่อจบงานแล้วยอดไม่ครบเป้า หรือผลิตดีเกินเป้า */
  close_reason: z.string().trim().max(500).optional().default(""),
  carton_over_qty: qty.optional(),
  carton_short_qty: qty.optional(),
  carton_over_item_id: z.string().trim().max(100).optional(),
  leftover_location_id: z.string().trim().max(100).optional(),
  idempotency_key: z.string().trim().min(8, "idempotency key ไม่ถูกต้อง").max(100),
}).superRefine((value, ctx) => {
  if ((value.carton_over_qty || 0) > 0 && !value.carton_over_item_id) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "กรุณาเลือกตัวไหนเกินจากลัง", path: ["carton_over_item_id"] });
  }
  if ((value.carton_over_qty || 0) > 0 && !value.leftover_location_id) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "กรุณาเลือกที่เก็บของเกินในโกดัง 2", path: ["leftover_location_id"] });
  }
  const lines = value.receipt_locations || [];
  if (lines.length) {
    const ids = lines.map((line) => line.location_id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "เลือกที่เก็บไม่ให้ซ้ำ", path: ["receipt_locations"] });
    }
    if (value.good_qty > 0) {
      const sum = Math.round(lines.reduce((total, line) => total + line.qty, 0) * 100) / 100;
      const good = Math.round(value.good_qty * 100) / 100;
      if (sum !== good) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "รวมจำนวนที่เก็บต้องเท่ากับยอดผลิตดี", path: ["receipt_locations"] });
      }
    }
  }
});

export const adjustProductionSchema = z.object({
  /** ยอดสะสมใหม่ที่ต้องการแก้เป็น (ไม่ใช่ delta) — ระบบคำนวณส่วนต่างเอง */
  new_good_qty: qty,
  new_defect_qty: qty,
  reason: z.string().trim().min(1, "กรุณาระบุเหตุผลการปรับปรุงยอด").max(500, "เหตุผลยาวเกินไป"),
  idempotency_key: z.string().trim().min(8, "idempotency key ไม่ถูกต้อง").max(100),
});

export const cancelProductionJobSchema = z.object({
  reason: z.string().trim().min(1, "กรุณาระบุเหตุผลการยกเลิก").max(500, "เหตุผลยาวเกินไป"),
});

export const reopenProductionJobSchema = z.object({
  reason: z.string().trim().min(1, "กรุณาระบุเหตุผลการเปิดงานผลิตต่อ").max(500, "เหตุผลยาวเกินไป"),
});

export type CreateProductionJobInput = z.infer<typeof createProductionJobSchema>;
export type UpdateProductionJobInput = z.infer<typeof updateProductionJobSchema>;
export type ReportProductionInput = z.infer<typeof reportProductionSchema>;
export type AdjustProductionInput = z.infer<typeof adjustProductionSchema>;

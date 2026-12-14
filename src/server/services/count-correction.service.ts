import { z } from "zod";
import { query, withDatabaseTransaction } from "@/server/repositories/postgres/database";
import { appendPostgresRows, ensurePostgresTab } from "@/server/repositories/postgres/tab-adapter";
import { authorize, PERMISSIONS, type Actor } from "@/server/security";
import { CountProblem } from "./count-problem";

const target = z.object({
  warehouse: z.string().trim().min(1),
  request: z.uuid(),
  version: z.int().nonnegative(),
});
export const correctionCommand = z.discriminatedUnion("action", [
  target.extend({ action: z.literal("correct"), quantity: z.number().min(0).max(99999999999.999).multipleOf(0.001) }),
  target.extend({ action: z.literal("delete") }),
]);

// Keep each scan immutable for receipt retries. Only its latest correction contributes to totals.
export function correctionJoin(warehouse: "$1" | "$3") {
  return `left join (
    select distinct on (c.cells->>0) c.cells->>0 as scan_id, (c.cells->>1)::numeric as quantity, c.row_no as version,
      c.cells->>6 = 'delete' as deleted
    from storage_rows c join storage_tabs t using(tab_id)
    where t.name='StockCountCorrections/' || ${warehouse}
    order by c.cells->>0, c.row_no desc
  ) correction on correction.scan_id=e.request_id::text`;
}

export async function correctCount(cmd: z.infer<typeof correctionCommand>, actor: Actor) {
  if (actor.role !== "ADMIN") throw new CountProblem("เฉพาะแอดมินที่แก้ไขยอดตรวจนับได้", 403);
  authorize(actor, PERMISSIONS.STOCK_COUNT_VIEW, cmd.warehouse);
  return withDatabaseTransaction(async () => {
    const [entry] = await query<{ quantity: number; version: number; closed: boolean; deleted: boolean | null }>(`
      select coalesce(correction.quantity,e.entered_qty) quantity, coalesce(correction.version,0) as version,
        r.closed_at is not null as closed, correction.deleted
      from stock_count_entries e join stock_count_rounds r using(round_id)
      ${correctionJoin("$1")}
      where r.warehouse_id=$1 and e.request_id=$2`, [cmd.warehouse, cmd.request]);
    if (!entry) throw new CountProblem("ไม่พบรายการตรวจนับในโกดังนี้", 404);
    if (entry.closed) throw new CountProblem("รอบนี้จบแล้ว ไม่สามารถแก้จำนวนได้");
    if (entry.deleted) throw new CountProblem("รายการนี้ถูกลบแล้ว กรุณาโหลดข้อมูลใหม่");
    if (entry.version !== cmd.version) throw new CountProblem("ยอดเดิมเปลี่ยนแล้ว กรุณาปิดหน้าต่างแล้วเลือกใหม่");
    if (cmd.action === "delete" || entry.quantity !== cmd.quantity) {
      const tab = await ensurePostgresTab(`StockCountCorrections/${cmd.warehouse}`,
        ["request_id", "quantity", "previous_qty", "edited_by", "editor_name", "edited_at", "action"]);
      await appendPostgresRows(tab, [[cmd.request, cmd.action === "delete" ? 0 : cmd.quantity, entry.quantity,
        actor.id, actor.username, new Date().toISOString(), cmd.action]]);
    }
    return cmd.action === "delete" ? { deleted: true } : { quantity: cmd.quantity };
  });
}

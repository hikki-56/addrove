import { useEffect, useState } from "react";
import { countComparisonKind, countComparisonLabel } from "@/lib/count-comparison";
import { getWarehouseName } from "@/lib/warehouse-utils";
import { M3Empty, M3ErrorBanner, M3ErrorState, M3Skeleton } from "@/components/ui/m3";
import type { DailyCountReport, LiveCountRow } from "@/types/count-round";
import { dateLabel, errorText, getCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import { CountActions, type EditTarget } from "./EditCountDialog";
import type { ReferenceHandler } from "./EditReferenceDialog";
import ReferenceUpload from "./ReferenceUpload";

const slots = ["wh-01", "wh-02", "wh-03", "wh-04", "wh-05", "wh-06"];

export default function AdminCountPanel({ warehouses, onImported, version, onEdit, onReference }: {
  onReference?: ReferenceHandler;
  onEdit?: (target: EditTarget) => void;
  warehouses: { warehouse_id: string; warehouse_name: string }[];
  onImported: () => void;
  version: number;
}) {
  const [rows, setRows] = useState<LiveCountRow[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const cache = new Map<string, { revision: string; rows: LiveCountRow[] }>();
    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const warehouses = await getCount<{ warehouse_id: string; warehouse_name: string; date: string; revision: string; has_counts: boolean }[]>({ live: "1" }, controller.signal);
        const lists = await Promise.all(warehouses.filter(w => w.has_counts).map(async w => {
          const previous = cache.get(w.warehouse_id);
          if (previous?.revision === w.revision) return previous.rows;
          const report = await getCount<DailyCountReport>({ warehouse: w.warehouse_id, date: w.date, comparison: "1" }, controller.signal);
          const editable = new Map<string, LiveCountRow["entries"]>();
          const latest = new Map<string, DailyCountReport["entries"][number]>();
          const counted = new Map<string, number>();
          for (const e of report.entries) {
            if (e.editable) {
              const group = editable.get(e.product_id) ?? [];
              group.push(e);
              editable.set(e.product_id, group);
            }
            if (!latest.has(e.product_id)) latest.set(e.product_id, e);
            counted.set(e.product_id, Math.round(((counted.get(e.product_id) ?? 0) + e.quantity) * 1000) / 1000);
          }
          const totals = new Map(report.totals.map(t => [t.product_id, t]));
          const rows = [...latest.values()].map(e => ({ ...e, entries: editable.get(e.product_id) ?? [], warehouse_id: w.warehouse_id, warehouse_name: w.warehouse_name,
            reference_id: report.reference?.id ?? null, expected: totals.get(e.product_id)?.expected ?? null, counted: totals.get(e.product_id)?.counted ?? counted.get(e.product_id)! }));
          cache.set(w.warehouse_id, { revision: w.revision, rows });
          return rows;
        }));
        const data = lists.flat().sort((a,b) => b.counted_at.localeCompare(a.counted_at));
        if (!controller.signal.aborted) { setRows(data); setError(""); }
      } catch (e) {
        if (!controller.signal.aborted) setError(errorText(e));
      } finally { pending = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 1500);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [version]);

  return <>
    <section className="space-y-3">
      <div>
        <h2 className="text-xl font-bold text-m3-grey-800">ไฟล์ Express แยกตามโกดัง</h2>
        <p className="mt-0.5 text-sm text-m3-grey-600">ลากไฟล์ .xlsx หรือ .csv มาวางในช่องของโกดัง หรือกดนำเข้าไฟล์เทียบยอด ระบบเทียบยอดรวมรายวันของโกดังนั้น</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {slots.map(id => {
          const warehouse = warehouses.find(w => w.warehouse_id === id);
          return warehouse ? <ReferenceUpload key={id} warehouse={id} name={warehouse.warehouse_name} onImported={onImported}
            onReference={onReference && (() => onReference({ warehouse: id, warehouseName: warehouse.warehouse_name }))} />
            : <div key={id} className="m3-card p-4"><strong>{getWarehouseName(id)}</strong><p className="text-sm text-m3-grey-600">โกดังนี้ยังไม่เปิดใช้งาน</p></div>;
        })}
      </div>
    </section>
    <section className="m3-card space-y-3 p-4 sm:p-6" aria-label="ผลเทียบยอดล่าสุด">
      <h2 className="text-xl font-bold text-m3-grey-800">ผลเทียบยอดล่าสุด · วันนี้</h2>
      {error && !rows && <M3ErrorState title={`โหลดผลล่าสุดไม่สำเร็จ · ${error}`} />}
      {error && rows && <M3ErrorBanner message={`โหลดผลล่าสุดไม่สำเร็จ · ${error}`} />}
      {!rows && !error && <M3Skeleton rows={4} label="กำลังโหลดผลตรวจนับ…" />}
      {rows?.length === 0 && <M3Empty title="รอพนักงานบันทึกรายการตรวจนับ" />}
      {!!rows?.length && <div className="max-h-[28rem] overflow-auto">
        <table className="m3-table text-sm">
          <thead className="sticky top-0 z-10"><tr>{["โกดัง", "สินค้า", "ยอด Express", "ยอดนับรวม", "ผลเทียบยอด", "นับล่าสุด"].map(label =>
            <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => {
            const match = row.expected === row.counted;
            const status = row.reference_id === null ? "ยังไม่มีไฟล์เทียบยอด"
              : row.expected === null ? `ไม่พบในไฟล์ · เกิน ${row.counted} ${row.base_unit}`
              : match ? "ตรงกัน" : `${countComparisonLabel(row.expected, row.counted)} ${row.base_unit}`;
            const tone = row.reference_id === null ? "m3-label-default" : match ? "m3-label-success"
              : countComparisonKind(row.expected, row.counted) === "short" ? "m3-label-error" : "m3-label-warning";
            return <tr key={row.warehouse_id + row.product_id}>
              <td>{row.warehouse_name}</td>
              <td className="!whitespace-normal"><span className="font-semibold tabular-nums">{row.sku}</span> · {row.product_name}</td>
              <td className="tabular-nums">{row.expected ?? "—"}
                {onReference && row.expected !== null && <div className="mt-1">
                  <button type="button" className="m3-btn m3-btn-outline m3-btn-sm min-h-9"
                    onClick={() => onReference({ warehouse: row.warehouse_id, warehouseName: row.warehouse_name, product: row.product_id })}>แก้ยอดในไฟล์</button>
                </div>}
              </td>
              <td className="font-bold tabular-nums">{row.counted} {row.base_unit}
                {onEdit && <div className="mt-1"><CountActions entries={row.entries} onEdit={(entries, action) =>
                  onEdit({ warehouse: row.warehouse_id, warehouseName: row.warehouse_name, entries, action })} /></div>}
              </td>
              <td><span className={`m3-label tabular-nums ${tone}`}>{status}</span></td>
              <td className="text-m3-grey-600">{row.counter_name} · {dateLabel(row.counted_at)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </section>
  </>;
}

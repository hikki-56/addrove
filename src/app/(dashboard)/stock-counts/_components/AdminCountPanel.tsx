import { useEffect, useState } from "react";
import { countComparisonLabel } from "@/lib/count-comparison";
import { getWarehouseName } from "@/lib/warehouse-utils";
import type { LiveCountRow } from "@/types/count-round";
import { dateLabel, errorText, getCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import ReferenceUpload from "./ReferenceUpload";

const slots = ["wh-01", "wh-02", "wh-03", "wh-04", "wh-05", "wh-06"];

export default function AdminCountPanel({ warehouses, onImported, version }: {
  warehouses: { warehouse_id: string; warehouse_name: string }[];
  onImported: () => void;
  version: number;
}) {
  const [rows, setRows] = useState<LiveCountRow[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const data = await getCount<LiveCountRow[]>({ live: "1" }, controller.signal);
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
      <h2 className="text-xl font-bold">ไฟล์ Express แยกตามโกดัง</h2>
      <p className="text-sm text-m3-grey-600">ลากไฟล์ .xlsx หรือ .csv มาวางในช่องของโกดัง หรือกดนำเข้าไฟล์เทียบยอด ไฟล์ล่าสุดใช้กับรอบที่กำลังนับและรอบถัดไป</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {slots.map(id => {
          const warehouse = warehouses.find(w => w.warehouse_id === id);
          return warehouse ? <ReferenceUpload key={id} warehouse={id} name={warehouse.warehouse_name} onImported={onImported} />
            : <div key={id} className="m3-card p-4"><strong>{getWarehouseName(id)}</strong><p>โกดังนี้ยังไม่เปิดใช้งาน</p></div>;
        })}
      </div>
    </section>
    <section className="m3-card space-y-3 p-4" aria-label="ผลเทียบยอดล่าสุด">
      <h2 className="text-xl font-bold">ผลเทียบยอดล่าสุด · รอบที่กำลังนับ</h2>
      {error && <p role="alert">โหลดผลล่าสุดไม่สำเร็จ · {error}</p>}
      {!rows && !error && <p>กำลังโหลดผลตรวจนับ…</p>}
      {rows?.length === 0 && <p>รอพนักงานบันทึกรายการตรวจนับ</p>}
      {!!rows?.length && <div className="max-h-96 overflow-auto">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-white"><tr>{["โกดัง", "สินค้า", "ยอด Express", "ยอดนับรวม", "ผลเทียบยอด", "นับล่าสุด"].map(label =>
            <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => {
            const match = row.expected === row.counted;
            const status = row.reference_id === null ? "ยังไม่มีไฟล์เทียบยอด"
              : row.expected === null ? `ไม่พบในไฟล์ · เกิน ${row.counted} ${row.base_unit}`
              : match ? "ตรงกัน" : `${countComparisonLabel(row.expected, row.counted)} ${row.base_unit}`;
            return <tr key={row.round_id + row.product_id} className="border-t border-m3-grey-200">
              <td className="p-2">{row.warehouse_name}</td><td className="p-2">{row.sku} · {row.product_name}</td>
              <td className="p-2">{row.expected ?? "—"}</td><td className="p-2">{row.counted} {row.base_unit}</td>
              <td className={`p-2 font-semibold ${row.reference_id === null ? "" : match ? "text-green-800" : "text-red-800"}`}>{status}</td>
              <td className="p-2">{row.counter_name} · {dateLabel(row.counted_at)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </section>
  </>;
}

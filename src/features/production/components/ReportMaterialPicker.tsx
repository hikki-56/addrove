"use client";

import { useEffect, useState } from "react";
import { m3Cls } from "@/components/ui/m3";
import { productionApi } from "@/features/production/lib/api";
import type { ReportMaterialOption } from "@/types/production-bom";

interface Props {
  jobNo: string;
  disabled: boolean;
  selected: ReportMaterialOption[];
  onAdd: (option: ReportMaterialOption) => void;
}

export default function ReportMaterialPicker({ jobNo, disabled, selected, onAdd }: Props) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [options, setOptions] = useState<ReportMaterialOption[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const url = `/api/production/jobs/${encodeURIComponent(jobNo)}/report/materials?q=${encodeURIComponent(term)}`;
      const result = await productionApi<ReportMaterialOption[]>(url, "GET", undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setOptions(result.data ?? []);
      setError(result.success ? "" : result.message);
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [jobNo, open, term]);

  const search = (value: string) => { setTerm(value); setOptions(null); setError(""); };
  const choices = options?.filter(o => !selected.some(s => s.product_id === o.product_id));
  if (!open) return <button type="button" disabled={disabled} className="m3-btn m3-btn-outline w-full"
    onClick={() => { search(""); setOpen(true); }}>เพิ่มวัตถุดิบ</button>;
  return <div className="space-y-2 rounded-xl bg-m3-grey-100 p-3">
    <div className="flex items-center justify-between">
      <p className="text-sm font-semibold">เพิ่มวัตถุดิบจากโกดัง 2</p>
      <button type="button" disabled={disabled} className="m3-btn m3-btn-sm m3-btn-text" onClick={() => setOpen(false)}>ยกเลิก</button>
    </div>
    <input type="search" aria-label="ค้นหาวัตถุดิบ" placeholder="ค้นหาชื่อ SKU หรือบาร์โค้ด" className={m3Cls.input}
      disabled={disabled} value={term} onChange={e => search(e.target.value)} />
    <div className="max-h-56 space-y-1 overflow-y-auto text-sm">
      {error ? <p role="alert" className="text-m3-error-dark">{error}</p>
        : !choices ? <p>กำลังค้นหา…</p>
        : !choices.length ? <p>ไม่พบวัตถุดิบอื่นที่มีสต็อก ลองค้นหาด้วยรหัสสินค้า</p>
        : choices.map(o => <button key={JSON.stringify([o.product_id, o.location_id])} type="button" disabled={disabled}
          className="block w-full rounded-lg bg-white p-2 text-left hover:bg-m3-grey-200"
          onClick={() => { onAdd(o); setOpen(false); }}>
          <span className="block font-semibold">{o.sku} · {o.name}</span>
          <span className="text-xs">จุดรับ {o.location_code} · คงเหลือ {o.quantity} {o.stock_unit}</span>
        </button>)}
    </div>
  </div>;
}

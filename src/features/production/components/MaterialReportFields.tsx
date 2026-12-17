"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ExtraMaterialActual, ProductionMaterialActual, ProductionMaterialPlan, ReportMaterialOption } from "@/types/production-bom";
import { isValidProductionStockQuantity, previewProductionBom } from "@/lib/production-bom";
import { m3Cls } from "@/components/ui/m3";
import type { ReportLocationOption } from "@/features/production/lib/report-locations";
import { parseQtyInput, roundQty } from "@/features/production/lib/quantity";
import ReasonSelect from "./ReasonSelect";
import ReportMaterialPicker from "./ReportMaterialPicker";

export interface MaterialReportValue {
  payload: {
    materials: ProductionMaterialActual[];
    extra_materials?: ExtraMaterialActual[];
    receipt_location_id: string;
    receipt_locations: Array<{ location_id: string; qty: number }>;
    material_reason: string;
  };
  error: string | null;
}

interface Props {
  locations: ReportLocationOption[];
  locationError: string | null;
  unit: string;
  jobNo: string;
  plan: ProductionMaterialPlan;
  good: number;
  defect: number;
  over: number;
  disabled: boolean;
  onChange: (value: MaterialReportValue) => void;
}

type ReceiptLine = { key: string; location_id: string; qty: string };
type Edit = { used?: string; scrap?: string; cause?: string; removed?: boolean };
const quantityClass = "mt-1 h-11 w-full rounded-lg border border-[rgba(145,158,171,0.32)] px-2 text-right text-lg font-bold tabular-nums";

export default function MaterialReportFields({ jobNo, locations, locationError, unit, plan, good, defect, over, disabled, onChange }: Props) {
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [extras, setExtras] = useState<ReportMaterialOption[]>([]);
  const [lines, setLines] = useState<ReceiptLine[]>([{ key: "1", location_id: "", qty: "" }]);
  const autoQty = useRef("");
  const nextKey = useRef(2);
  const [reason, setReason] = useState("");
  const canEdit = over > 0 && good > 0;
  const preview = useMemo(() => previewProductionBom(plan.snapshot, good, plan.selection, {
    allowZero: true, editableUsage: canEdit,
  }), [plan, good, canEdit]);

  useEffect(() => {
    setLines((current) => {
      if (current.length !== 1) return current;
      const nextQty = good > 0 ? String(good) : "";
      if (current[0].qty === nextQty) return current;
      if (current[0].qty === "" || current[0].qty === autoQty.current) {
        autoQty.current = nextQty;
        return [{ ...current[0], qty: nextQty }];
      }
      return current;
    });
  }, [good]);
  const rows = useMemo(() => {
    const planned = preview.materials.map(i => {
      const primaryId = plan.selection.material_locations?.[String(i.item_id)];
      const sourceNames = (primaryId ? [...new Set([primaryId, ...plan.selection.material_extra_locations?.[String(i.item_id)] || []])] : []).flatMap(id => {
        const source = plan.stock_locations?.find(l => l.product_id === i.product_id && l.location_id === id);
        return source ? [source.location_code || source.location_name] : [];
      });
      return { ...i, key: String(i.item_id), expected: i.stock_qty ?? 0, pickup: sourceNames.join(" + ") };
    });
    const added = canEdit ? extras.map(i => ({ ...i, key: `extra-${i.product_id}`, expected: 0, pickup: i.location_code })) : [];
    return [...planned, ...added].map(i => {
      const edit = edits[i.key];
      const removed = canEdit && !!edit?.removed;
      const used = canEdit ? edit?.used ?? ("item_id" in i ? String(i.expected) : "") : String(i.expected);
      const scrap = edit?.scrap ?? "0";
      const used_qty = removed ? 0 : used.trim() ? Number(used) : NaN;
      const scrap_qty = removed ? 0 : scrap.trim() ? Number(scrap) : NaN;
      const scrap_cause = scrap_qty > 0 ? edit?.cause?.trim() || "" : "";
      return { ...i, removed, used, scrap, actual: { used_qty, scrap_qty, scrap_cause } };
    });
  }, [plan, preview, canEdit, extras, edits]);

  const changed = rows.some(i => !("item_id" in i) || i.actual.used_qty !== i.expected);
  const value = useMemo<MaterialReportValue>(() => {
    let error = preview.issues[0] || null;
    const materials: ProductionMaterialActual[] = [];
    const added: ExtraMaterialActual[] = [];
    for (const i of rows) {
      const { used_qty, scrap_qty, scrap_cause } = i.actual;
      if (!isValidProductionStockQuantity(used_qty, i.stock_unit) || !isValidProductionStockQuantity(scrap_qty, i.stock_unit)) error ||= `${i.sku}: จำนวนไม่ถูกต้องตามหน่วย ${i.stock_unit}`;
      if (scrap_qty > 0 && !scrap_cause) error ||= `เลือกสาเหตุ: ${i.sku}`;
      if ("item_id" in i) materials.push({ item_id: i.item_id, ...i.actual });
      else {
        if (used_qty + scrap_qty <= 0) error ||= `${i.sku}: ระบุจำนวนวัตถุดิบที่เพิ่ม`;
        added.push({ product_id: i.product_id, location_id: i.location_id, stock_unit: i.stock_unit, ...i.actual });
      }
    }
    const filled = lines.filter((line) => line.location_id || line.qty.trim());
    const receipt_locations: Array<{ location_id: string; qty: number }> = [];
    if (good > 0) {
      if (!filled.length) error ||= "กรุณาเลือกที่เก็บสินค้า";
      const ids = new Set<string>();
      let sum = 0;
      for (const line of filled) {
        if (!line.location_id) { error ||= "กรุณาเลือกที่เก็บสินค้า"; continue; }
        if (ids.has(line.location_id)) error ||= "เลือกที่เก็บไม่ให้ซ้ำ";
        ids.add(line.location_id);
        const parsed = parseQtyInput(line.qty, { allowEmpty: false, allowZero: false });
        if (!parsed.ok) { error ||= parsed.error; continue; }
        receipt_locations.push({ location_id: line.location_id, qty: parsed.value });
        sum = roundQty(sum + parsed.value);
      }
      if (receipt_locations.length === filled.length && sum !== roundQty(good)) error ||= "รวมจำนวนที่เก็บต้องเท่ากับยอดผลิตดี";
    }
    if (good > 0 && locationError) error ||= locationError;
    if (defect > 0 && !rows.some(i => i.actual.scrap_qty > 0)) error ||= "ใส่จำนวนเสียวัตถุดิบ";
    if (canEdit && !rows.some(i => i.actual.used_qty > 0)) error ||= "กรุณาระบุวัตถุดิบที่ใช้ผลิตอย่างน้อย 1 รายการ";
    if (changed && !reason.trim()) error ||= "ใช้วัตถุดิบไม่ตรงสูตร กรุณาบอกเหตุผล";
    return { payload: { materials, ...(added.length ? { extra_materials: added } : {}),
      receipt_location_id: receipt_locations[0]?.location_id || filled[0]?.location_id || "", receipt_locations, material_reason: changed ? reason.trim() : "" }, error };
  }, [preview, rows, good, lines, locationError, changed, reason, canEdit, defect]);
  useEffect(() => { onChange(value); }, [value, onChange]);
  const edit = (key: string, change: Edit) => setEdits(old => ({ ...old, [key]: { ...old[key], ...change } }));

  const updateLine = (key: string, change: Partial<ReceiptLine>) => setLines((current) => current.map((line) => line.key === key ? { ...line, ...change } : line));
  const fieldClass = "h-11 w-full px-3 tabular-nums rounded-lg border border-[rgba(145,158,171,0.32)] bg-white text-sm text-m3-grey-800 focus:border-m3-grey-800 focus:ring-1 focus:ring-m3-grey-800 focus:outline-none disabled:bg-m3-grey-100 disabled:text-m3-grey-500";
  const usedIds = new Set(lines.map((line) => line.location_id).filter(Boolean));
  const canRemove = lines.length > 1;
  const locationField = <div className="space-y-2">
    <div className="flex items-end gap-2">
      <p className="min-w-0 flex-1 text-sm font-semibold">ผลิตได้จริงเก็บที่</p>
      <p className="w-28 shrink-0 text-sm font-semibold">{unit || "จำนวน"}</p>
      <span className="w-10 shrink-0" aria-hidden />
    </div>
    {lines.map((line, index) => (
      <div key={line.key} className="flex items-center gap-2">
        <label className="min-w-0 flex-1 text-sm">
          <span className="sr-only">ที่เก็บ {index + 1}</span>
          <select disabled={disabled} value={line.location_id} onChange={e => updateLine(line.key, { location_id: e.target.value })} className={fieldClass}>
            <option value="">เลือกที่เก็บ</option>
            {locations.filter((item) => item.location_id === line.location_id || !usedIds.has(item.location_id)).map((item) => (
              <option key={item.location_id} value={item.location_id}>{item.label || item.location_code}</option>
            ))}
          </select>
        </label>
        <label className="w-28 shrink-0 text-sm">
          <span className="sr-only">{unit || "จำนวน"} {index + 1}</span>
          <input aria-label={`จำนวนที่เก็บ ${index + 1}`} type="number" inputMode="decimal" min="0" step="any" disabled={disabled} value={line.qty}
            onChange={e => updateLine(line.key, { qty: e.target.value })} className={`${fieldClass} text-right font-bold`} />
        </label>
        <button type="button" aria-label="ลบที่เก็บ" disabled={disabled || !canRemove} onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))} className={`h-11 w-10 shrink-0 rounded-lg text-lg font-bold text-m3-grey-600 hover:bg-m3-grey-100 disabled:text-m3-grey-400 ${canRemove ? "" : "invisible pointer-events-none"}`}>×</button>
      </div>
    ))}
    {locations.some((item) => !usedIds.has(item.location_id)) && <button type="button" disabled={disabled} onClick={() => setLines((current) => [...current, { key: String(nextKey.current++), location_id: "", qty: "" }])} className="text-sm font-semibold text-m3-grey-800">เพิ่มที่เก็บ</button>}
  </div>;
  return <section className="space-y-3">
    {locationField}
    <h3 className="text-sm font-semibold">วัตถุดิบ</h3>
    {canEdit && <p className="text-sm text-m3-primary-dark">ผลิตเกินเป้า {over} {plan.snapshot.unit} · ปรับวัตถุดิบที่ใช้จริงได้เฉพาะรอบนี้</p>}
    {rows.map(i => {
      if (i.removed) return <div key={i.key} className="flex items-center justify-between rounded-lg bg-m3-grey-100 p-2 text-xs">
        <span>นำ {i.sku} ออกแล้ว</span>
        <button type="button" disabled={disabled} className="m3-btn m3-btn-sm m3-btn-text" aria-label={`คืนวัตถุดิบ ${i.sku}`}
          onClick={() => edit(i.key, { removed: false })}>คืนรายการ</button>
      </div>;
      const total = i.actual.used_qty + i.actual.scrap_qty;
      return <div key={i.key} role="group" aria-label={`วัตถุดิบ ${i.sku}`} className="space-y-2 rounded-xl border border-[rgba(145,158,171,0.2)] bg-white p-3">
        <div className={canEdit ? "grid grid-cols-2 gap-3" : "flex items-center gap-3"}>
          <div className="col-span-2 flex min-w-0 flex-1 items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">{i.name || i.sku}</p>
              <p className="mt-1 text-xs text-m3-grey-500">{i.sku} · {"item_id" in i ? `${canEdit ? "ตามสูตร" : "ใช้"} ${i.expected} ${i.stock_unit}` : "เพิ่มนอกสูตร"}</p>
              {i.pickup && <p className="mt-1 text-xs font-semibold text-m3-primary-dark">จุดรับ: {i.pickup}</p>}
            </div>
            {canEdit && <button type="button" disabled={disabled} aria-label={`ลบวัตถุดิบ ${i.sku}`} className="m3-btn m3-btn-sm text-m3-error-dark"
              onClick={() => {
                if ("item_id" in i) edit(i.key, { removed: true });
                else {
                  setExtras(old => old.filter(o => o.product_id !== i.product_id));
                  setEdits(old => { const next = { ...old }; delete next[i.key]; return next; });
                }
              }}>ลบ</button>}
          </div>
          {canEdit && <label className="text-xs font-semibold">ใช้จริง ({i.stock_unit})
            <input aria-label={`ใช้ผลิต ${i.sku}`} type="number" inputMode="decimal" min="0" step="any" placeholder="0"
              disabled={disabled} value={i.used} onChange={e => edit(i.key, { used: e.target.value })} className={quantityClass} />
          </label>}
          <label className={`text-xs font-semibold ${canEdit ? "" : "w-24 shrink-0"}`}>เสีย ({i.stock_unit})
            <input aria-label={`วัตถุดิบเสีย ${i.sku}`} type="number" inputMode="decimal" min="0" step="any" disabled={disabled}
              value={i.scrap} onChange={e => edit(i.key, { scrap: e.target.value })} className={quantityClass} />
          </label>
        </div>
        {canEdit && Number.isFinite(total) && <p className="text-xs font-semibold">รวมตัดสต็อก {Math.round(total * 1000) / 1000} {i.stock_unit}</p>}
        {i.actual.scrap_qty > 0 && <ReasonSelect label="สาเหตุ" ariaLabel={`สาเหตุวัตถุดิบเสีย ${i.sku}`} value={edits[i.key]?.cause || ""}
          options={["ชำรุด", "แตก", "ประกอบเสีย"]} disabled={disabled} onChange={cause => edit(i.key, { cause })} />}
      </div>;
    })}
    {canEdit && <ReportMaterialPicker jobNo={jobNo} selected={extras} disabled={disabled} onAdd={option => setExtras(old => [...old, option])} />}
    {changed && <label className="block text-sm font-semibold">เหตุผลที่ใช้วัตถุดิบต่างจากสูตร
      <input disabled={disabled} value={reason} maxLength={500} onChange={e => setReason(e.target.value)} className={`mt-1.5 ${m3Cls.input}`} />
    </label>}
  </section>;
}

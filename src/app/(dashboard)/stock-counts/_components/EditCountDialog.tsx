import { useEffect, useRef, useState } from "react";
import { dateLabel, errorText, sendCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import type { CountReportEntry } from "@/types/count-round";

export type CountAction = "correct" | "delete";
export type EntryHandler = (entries: CountReportEntry[], action: CountAction) => void;

export function CountActions({ entries, onEdit }: { entries?: CountReportEntry[]; onEdit?: EntryHandler }) {
  if (!onEdit || !entries?.length) return null;
  return <span className="inline-flex items-center gap-1 align-middle">
    <button type="button" className="m3-btn m3-btn-outline m3-btn-sm min-h-9"
      onClick={() => onEdit(entries, "correct")}>แก้จำนวน</button>
    <button type="button" className="m3-btn m3-btn-outline m3-btn-sm min-h-9 !text-red-700"
      onClick={() => onEdit(entries, "delete")}>ลบรายการ</button>
  </span>;
}

export interface EditTarget {
  action: CountAction;
  warehouse: string;
  warehouseName: string;
  entries: CountReportEntry[];
}

export default function EditCountDialog({ target, onClose }: { target: EditTarget; onClose: () => void }) {
  const { warehouse, warehouseName, entries } = target;
  const deleting = target.action === "delete";
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(entries.length === 1 ? entries[0] : undefined);
  const [quantity, setQuantity] = useState(selected ? String(selected.quantity) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const value = Number(quantity);
  const valid = quantity.trim() !== "" && Number.isFinite(value) && value >= 0 &&
    value <= 99999999999.999 && value === Number(value.toFixed(3));
  const disabled = !selected || (!deleting && (!valid || value === selected.quantity)) || saving || !!error;

  async function save() {
    if (!selected || disabled) return;
    setSaving(true);
    try {
      await sendCount({ action: target.action, warehouse, request: selected.request_id,
        version: selected.edit_version, quantity: deleting ? undefined : value });
      onClose();
    } catch (e) { setError(errorText(e)); setSaving(false); }
  }

  return <dialog ref={dialog} aria-labelledby="edit-count-title" className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white p-5 text-m3-grey-800 shadow-xl backdrop:bg-black/40"
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <header>
        <h2 id="edit-count-title" className="text-xl font-bold">{deleting ? "ลบรายการตรวจนับ" : "แก้จำนวนที่นับได้"}</h2>
        <p className="mt-1 break-words text-sm text-m3-grey-600">{warehouseName} · {entries[0].sku} · {entries[0].product_name}</p>
      </header>
      {entries.length > 1 && <label className="grid gap-1 font-semibold">เลือกรายการตรวจนับ
        <select className="min-h-12 w-full rounded-xl border px-3" disabled={saving || !!error}
          value={selected?.request_id ?? ""} onChange={e => {
            const row = entries.find(item => item.request_id === e.target.value);
            setSelected(row);
            setQuantity(row ? String(row.quantity) : "");
          }}>
          <option value="" disabled>เลือกรายการตรวจนับ</option>
          {entries.map(row => <option key={row.request_id} value={row.request_id}>
            {row.shelf_code} · {row.quantity} {row.base_unit} · {row.counter_name} · {dateLabel(row.counted_at)}
          </option>)}
        </select>
      </label>}
      {selected && <>
        <div className="rounded-xl bg-m3-grey-100 p-3 text-sm">
          <strong>ตำแหน่ง {selected.shelf_code} · ยอดเดิม {selected.quantity} {selected.base_unit}</strong>
          <p className="mt-1 text-m3-grey-600">{selected.counter_name} · {dateLabel(selected.counted_at)}</p>
        </div>
        {deleting ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">
          ยืนยันลบรายการนี้ออกจากยอดนับและรายงาน Excel หรือไม่? รายการอื่นของสินค้านี้จะยังอยู่
        </p> : <div className="space-y-2">
          <label className="grid gap-1 font-semibold">จำนวนใหม่ ({selected.base_unit})
            <input className="w-full rounded-xl border p-3 text-xl" type="number" inputMode="decimal" required
              min="0" max="99999999999.999" step="0.001" disabled={saving || !!error} value={quantity}
              onFocus={e => e.currentTarget.select()} onChange={e => setQuantity(e.target.value)} />
          </label>
          <p className="text-sm text-m3-grey-600">{valid ? "จำนวนใหม่จะแทนยอดเดิมเฉพาะรายการนี้" : "กรอกจำนวนตั้งแต่ 0 ถึง 99,999,999,999.999 ทศนิยมได้ไม่เกิน 3 ตำแหน่ง"}</p>
        </div>}
      </>}
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <footer className="flex justify-end gap-2">
        <button type="button" className="m3-btn m3-btn-outline min-h-11" disabled={saving} onClick={onClose}>{error ? "ปิดและโหลดใหม่" : "ยกเลิก"}</button>
        <button type="submit" className={deleting ? "m3-btn min-h-11 bg-red-700 text-white hover:bg-red-800" : "m3-btn m3-btn-dark min-h-11"} disabled={disabled}>
          {saving ? "กำลังบันทึก…" : deleting ? "ยืนยันลบรายการ" : "บันทึกจำนวน"}
        </button>
      </footer>
    </form>
  </dialog>;
}

import { useEffect, useRef, useState } from "react";
import { errorText, getCount, sendCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import type { CountReferenceFile, CountReferenceItem } from "@/types/count-round";

export interface ReferenceTarget {
  warehouse: string;
  warehouseName: string;
  product?: string;
}

export type ReferenceHandler = (target: ReferenceTarget) => void;
interface Props extends ReferenceTarget {
  onCancel: () => void;
  onSaved: (file: CountReferenceFile) => void;
}

type Reference = { file: CountReferenceFile; items: CountReferenceItem[] };

export default function EditReferenceDialog({ warehouse, warehouseName, product, onCancel, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Reference>();
  const [selected, setSelected] = useState<CountReferenceItem>();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(50);
  const [quantity, setQuantity] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function select(item?: CountReferenceItem) {
    setSelected(item);
    setQuantity(item ? String(item.expected_qty) : "");
  }

  useEffect(() => {
    const controller = new AbortController();
    const params = { warehouse, reference: "items", ...(product && { referenceProduct: product }) };
    getCount<Reference>(params, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (!result.items.length) throw new Error("ไม่พบรายการนี้ในไฟล์ล่าสุด");
      setData(result);
      if (result.items.length === 1) select(result.items[0]);
    }).catch(e => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [warehouse, product, attempt]);

  const value = Number(quantity);
  const valid = quantity.trim() !== "" && Number.isFinite(value) && value >= 0 &&
    value <= 99999999999.999 && value === Number(value.toFixed(3));
  const canSave = valid && selected && value !== selected.expected_qty && !saving && !error;

  async function save() {
    if (!canSave || !data || !selected) return;
    setSaving(true);
    try {
      const file = await sendCount<CountReferenceFile>({ action: "edit-reference", warehouse,
        fileId: data.file.id, row: selected.row_no, quantity: value });
      onSaved(file);
    } catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  }

  const term = search.trim().toLowerCase();
  const matches = !selected && data && (term ? data.items.filter(row =>
    [row.sku, row.file_code, row.product_name, row.shelf_code].some(s => s.toLowerCase().includes(term))) : data.items);
  const position = (row: CountReferenceItem) => row.shelf_code || "ไม่ระบุชั้น";

  return <dialog ref={dialog} aria-labelledby="edit-reference-title"
    className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white p-5 text-m3-grey-800 shadow-xl backdrop:bg-black/40"
    onCancel={event => { event.preventDefault(); if (!saving) onCancel(); }}>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <header>
        <h2 id="edit-reference-title" className="text-xl font-bold">แก้จำนวนในไฟล์ Express</h2>
        <p className="mt-1 break-all text-sm text-m3-grey-600">{warehouseName} · {data?.file.file_name}</p>
      </header>
      {!data && !error && <p role="status">กำลังโหลดรายการ…</p>}
      {matches && <>
        <input type="search" aria-label="ค้นหาสินค้าหรือชั้น" placeholder="ค้นหารหัสสินค้า ชื่อสินค้า หรือชั้น"
          className="w-full rounded-xl border p-3" value={search} onChange={e => { setSearch(e.target.value); setLimit(50); }} />
        <div className="max-h-[40dvh] divide-y divide-m3-grey-200 overflow-auto">
          {!matches.length && <p className="text-sm">ไม่พบรายการที่ค้นหา</p>}
          {matches.slice(0, limit).map(row => <button type="button" key={row.row_no}
            className="block w-full break-words rounded-lg p-2 text-left text-sm hover:bg-m3-grey-100" onClick={() => select(row)}>
            <strong className="block">{row.sku} · {row.product_name}</strong>
            {row.file_code !== row.product_id && row.file_code !== row.sku && `${row.file_code} · `}{position(row)} · {row.expected_qty} {row.base_unit}
          </button>)}
          {matches.length > limit && <button type="button" className="m3-btn m3-btn-outline w-full"
            onClick={() => setLimit(n => n + 50)}>แสดงเพิ่มเติม</button>}
        </div>
      </>}
      {selected && data && <>
        <div className="break-words rounded-xl bg-m3-grey-100 p-3 text-sm">
          <strong>{selected.sku} · {selected.product_name}</strong>
          <p>{selected.file_code !== selected.product_id && selected.file_code !== selected.sku && `${selected.file_code} · `}{position(selected)} · ยอดเดิม {selected.expected_qty} {selected.base_unit}</p>
          {data.items.length > 1 && <button type="button" className="mt-2 underline" disabled={saving || !!error}
            onClick={() => select()}>เลือกรายการอื่น</button>}
        </div>
        <label className="grid gap-1 font-semibold">จำนวนใหม่ในไฟล์ {selected.base_unit && `(${selected.base_unit})`}
          <input className="w-full rounded-xl border p-3 text-xl" type="number" inputMode="decimal" required
            min="0" max="99999999999.999" step="0.001" disabled={saving || !!error} value={quantity}
            onFocus={e => e.currentTarget.select()} onChange={e => setQuantity(e.target.value)} />
        </label>
        {!valid && <p className="text-sm text-red-800">กรอกจำนวนตั้งแต่ 0 ถึง 99,999,999,999.999 ทศนิยมได้ไม่เกิน 3 ตำแหน่ง</p>}
        <p className="text-sm text-m3-grey-600">ยอดใหม่ใช้เทียบตั้งแต่วันนี้จนกว่าจะมีไฟล์ใหม่ ยอดที่นับได้และไฟล์ต้นฉบับบนเครื่องจะไม่เปลี่ยน</p>
      </>}
      {error && <div role="alert" className="space-y-2 text-sm text-red-800">
        <p>{error}</p>
        <button type="button" className="m3-btn m3-btn-outline" onClick={() => {
          setData(undefined); select(); setError(""); setAttempt(n => n + 1);
        }}>โหลดข้อมูลล่าสุด</button>
      </div>}
      <footer className="flex justify-end gap-2">
        <button type="button" className="m3-btn m3-btn-outline min-h-11" disabled={saving} onClick={onCancel}>ยกเลิก</button>
        {selected && <button type="submit" className="m3-btn m3-btn-dark min-h-11" disabled={!canSave}>
          {saving ? "กำลังบันทึก…" : "บันทึกยอดในไฟล์"}
        </button>}
      </footer>
    </form>
  </dialog>;
}

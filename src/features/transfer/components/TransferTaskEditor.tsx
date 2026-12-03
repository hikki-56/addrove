import { useEffect, useState, type FormEvent } from "react";
import { normalizeWarehouseId } from "@/lib/warehouse-utils";
import { fetchAndSyncTransferNotifications, syncServerTransferNotifications, type TransferNotification } from "@/lib/transfer-notification-utils";
import type { Product, Warehouse } from "@/types/models";

interface Props {
  task: TransferNotification;
  warehouses: Warehouse[];
  onCancel: () => void;
  onSaved: () => void;
}

export default function TransferTaskEditor({ task, warehouses, onCancel, onSaved }: Props) {
  const warehouseId = (id: string) => warehouses.find(w => normalizeWarehouseId(w.warehouse_id) === normalizeWarehouseId(id))?.warehouse_id || id;
  const originalSource = warehouseId(task.from_warehouse_id);
  const [from, setFrom] = useState(originalSource);
  const [to, setTo] = useState(warehouseId(task.to_warehouse_id));
  const [productId, setProductId] = useState(task.product_id);
  const [quantity, setQuantity] = useState(String(task.qty));
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/products?warehouse_id=${encodeURIComponent(from)}`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const json = await response.json();
        const rows: Product[] = Array.isArray(json.data) ? json.data : json.data?.items;
        if (!Array.isArray(rows)) throw new Error();
        if (!controller.signal.aborted) setCatalog(rows);
      } catch {
        if (!controller.signal.aborted) setLoadError("โหลดรายการสินค้าไม่สำเร็จ กรุณาเปิดรายการอีกครั้ง");
      }
    }
    void load();
    return () => controller.abort();
  }, [from]);

  const originalItem = from === originalSource && productId === task.product_id;
  const selected = originalItem ? task : catalog.find(p => p.product_id === productId);
  const changed = !originalItem || to !== warehouseId(task.to_warehouse_id) || Number(quantity) !== task.qty;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!selected || !changed || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/movements/transfer/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product_id: selected.product_id, product_name: selected.product_name, sku: selected.sku, barcode: selected.barcode,
          from_warehouse_id: from, to_warehouse_id: to, qty: Number(quantity),
          from_location_id: originalItem ? task.from_location_id : catalog.find(p => p.product_id === productId)?.location,
          to_location_id: to === warehouseId(task.to_warehouse_id) ? task.to_location_id : "",
          edit_revision: task.edit_revision ?? 0,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        if (response.status === 409) await fetchAndSyncTransferNotifications();
        throw new Error(json.message || "บันทึกใบเบิกไม่สำเร็จ");
      }
      syncServerTransferNotifications([json.data], { partial: true });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "บันทึกใบเบิกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  const control = "mt-1 h-11 w-full rounded-lg border border-m3-grey-300 bg-white px-3";
  return (
    <form onSubmit={save} aria-label="แก้ไขรายการเบิก" className="m3-card space-y-4 p-5">
      <h2 className="text-lg font-semibold">แก้ไขใบเบิก {task.doc_no}</h2>
      {Boolean(task.current_step) && <p className="text-sm text-m3-grey-700">เมื่อบันทึก พนักงานจะต้องเริ่มสแกนใบเบิกนี้ใหม่</p>}
      <fieldset disabled={saving} className="grid gap-3">
        <label>โกดังต้นทาง
          <select className={control} value={from} onChange={e => {
            setFrom(e.target.value); setProductId(""); setCatalog([]); setLoadError("");
            if (e.target.value === to) setTo(from);
          }}>
            {warehouses.map(w => <option key={w.warehouse_id} value={w.warehouse_id}>{w.warehouse_name}</option>)}
          </select>
        </label>
        <label>โกดังปลายทาง
          <select className={control} value={to} onChange={e => setTo(e.target.value)}>
            {warehouses.filter(w => w.warehouse_id !== from).map(w => <option key={w.warehouse_id} value={w.warehouse_id}>{w.warehouse_name}</option>)}
          </select>
        </label>
        <label>สินค้า
          <select className={control} value={productId} required onChange={e => setProductId(e.target.value)}>
            <option value="">เลือกสินค้า</option>
            {from === originalSource && <option value={task.product_id}>{task.sku} · {task.product_name}</option>}
            {catalog.filter(p => from !== originalSource || p.product_id !== task.product_id).map(p =>
              <option key={p.product_id} value={p.product_id}>{p.sku} · {p.product_name}</option>)}
          </select>
        </label>
        <label>จำนวนที่ต้องเบิก
          <input className={control} type="number" inputMode="numeric" min="1" step="1" required
            value={quantity} onChange={e => setQuantity(e.target.value)} />
        </label>
      </fieldset>
      {(error || loadError) && <p role="alert" className="text-sm text-m3-error-dark">{error || loadError}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="m3-btn m3-btn-outline" disabled={saving} onClick={onCancel}>ยกเลิกการแก้ไข</button>
        <button type="submit" className="m3-btn m3-btn-primary" disabled={saving || !selected || !changed}>{saving ? "กำลังบันทึก…" : "บันทึกการแก้ไข"}</button>
      </div>
    </form>
  );
}

"use client";

import { useRef, useState } from "react";
import { v4 as uuid } from "uuid";
import BarcodeScanInput from "@/components/scanner/BarcodeScanInput";
import CameraBarcodeScannerModal from "@/components/ui/CameraBarcodeScannerModal";
import { todayBangkokIsoDate } from "@/lib/express-status-utils";
import type { OfficeInventory } from "@/types/office";
import { OfficeDialog, OfficeError, OfficeProductIdentity, officeNumber, officeRequest } from "./OfficeUi";

export default function OfficeLocationDialog({ inventory, onClose, onSaved }: {
  inventory: OfficeInventory;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [input, setInput] = useState("");
  const [barcode, setBarcode] = useState("");
  const [camera, setCamera] = useState(false);
  const [sourceKey, setSourceKey] = useState("");
  const [destinationId, setDestinationId] = useState("");
  const [qty, setQty] = useState("1");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const attempt = useRef<{ payload: string; key: string; date: string } | null>(null);
  const sources = inventory.products.filter(item => item.barcode === barcode);
  const source = sources.find(item => JSON.stringify([item.product_id, item.location_id]) === sourceKey);
  const destinations = inventory.locations.filter(location => location.location_id !== source?.location_id);
  const destination = destinations.find(location => location.planned_location_id === destinationId);

  function scan(raw: string) {
    const code = raw.trim();
    const matches = inventory.products.filter(item => item.barcode === code);
    setCamera(false);
    setInput("");
    setError(matches.length ? "" : `ไม่พบสินค้าบาร์โค้ด ${code} ในสต็อกออฟฟิศ`);
    setBarcode(matches.length ? code : "");
    const only = matches.length === 1 ? matches[0] : null;
    setSourceKey(only ? JSON.stringify([only.product_id, only.location_id]) : "");
    setDestinationId("");
    setQty(String(Math.min(1, only?.quantity ?? 1)));
  }

  async function save() {
    if (pending.current || !source || !destination) return;
    const quantity = Number(qty);
    if (!(quantity > 0 && quantity <= source.quantity)) return;
    const payload = { product_id: source.product_id, from_location_id: source.location_id, to_location_id: destination.planned_location_id, qty: quantity };
    const signature = JSON.stringify(payload);
    if (attempt.current?.payload !== signature) {
      attempt.current = { payload: signature, key: uuid(), date: todayBangkokIsoDate() };
    }
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await officeRequest("/api/office", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, document_date: attempt.current.date, idempotency_key: attempt.current.key }),
      });
      onSaved(`บันทึก ${source.sku} ที่ตำแหน่ง ${destination.location_code} แล้ว ${officeNumber(quantity)} ${source.base_unit}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกตำแหน่งไม่สำเร็จ");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return <>
    <OfficeDialog open={!camera} title="ระบุตำแหน่งสินค้า" onClose={() => { if (!pending.current) onClose(); }}>
      {error && <OfficeError message={error} />}
      {!barcode ? <>
        <label htmlFor="office-location-barcode" className="mb-2 block">สแกนบาร์โค้ดสินค้า</label>
        <BarcodeScanInput id="office-location-barcode" value={input} onChange={setInput} onScanSubmit={scan}
          placeholder="บาร์โค้ดสินค้า 13 หลัก" onOpenScannerModal={() => setCamera(true)} />
      </> : <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save(); }}>
        {source && <OfficeProductIdentity item={source} />}
        {sources.length === 1 && source
          ? <p>ตำแหน่งปัจจุบัน {source.location_code || "ไม่ระบุ"} · คงเหลือ {officeNumber(source.quantity)} {source.base_unit}</p>
          : <div className="office-field"><label htmlFor="office-location-source">สินค้าที่สแกนและตำแหน่งปัจจุบัน</label>
            <select id="office-location-source" value={sourceKey} required disabled={saving} onChange={e => {
              setSourceKey(e.target.value); setDestinationId(""); setError("");
              const row = sources[e.target.selectedIndex - 1];
              setQty(String(Math.min(1, row?.quantity ?? 1)));
            }}>
              <option value="">เลือกตำแหน่งที่นำสินค้าออก</option>
              {sources.map(item => {
                const key = JSON.stringify([item.product_id, item.location_id]);
                return <option key={key} value={key}>{item.sku} · {item.location_code || "ไม่ระบุ"} · {officeNumber(item.quantity)} {item.base_unit}</option>;
              })}
            </select>
          </div>}
        {source && <>
          <div className="office-field"><label htmlFor="office-location-target">ตำแหน่งปลายทาง</label>
            <select id="office-location-target" value={destinationId} required disabled={saving} onChange={e => setDestinationId(e.target.value)}>
              <option value="">{destinations.length ? "เลือกตำแหน่งจากผังออฟฟิศ K6" : "ไม่มีตำแหน่งปลายทางในผัง K6 ให้เลือก"}</option>
              {destinations.map(loc => <option key={loc.planned_location_id} value={loc.planned_location_id}>{loc.location_code}</option>)}
            </select>
          </div>
          <div className="office-field"><label htmlFor="office-location-qty">จำนวน ({source.base_unit})</label>
            <input id="office-location-qty" type="number" inputMode="decimal" min="0.001" step="0.001" max={source.quantity} required disabled={saving} value={qty} onChange={e => setQty(e.target.value)} />
          </div>
        </>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="office-button office-button-outline" disabled={saving} onClick={() => { setBarcode(""); setError(""); }}>สแกนใหม่</button>
          <button type="submit" className="office-button office-button-dark" disabled={saving || !source || !destination}>{saving ? "กำลังบันทึก…" : "บันทึกตำแหน่ง"}</button>
        </div>
      </form>}
    </OfficeDialog>
    <CameraBarcodeScannerModal isOpen={camera} onClose={() => setCamera(false)} onScan={scan} />
  </>;
}

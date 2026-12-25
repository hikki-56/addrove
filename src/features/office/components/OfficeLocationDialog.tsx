"use client";

import { useEffect, useRef, useState } from "react";
import { v4 as uuid } from "uuid";
import { feedbackError, feedbackSuccess } from "@/client/feedback";
import BarcodeScanInput from "@/components/scanner/BarcodeScanInput";
import CameraBarcodeScannerModal from "@/components/ui/CameraBarcodeScannerModal";
import { todayBangkokIsoDate } from "@/lib/express-status-utils";
import { findOfficeLocation, hasOfficeInventoryBarcode, OFFICE_LOCATION_CODE } from "@/lib/office";
import type { OfficeInventory, OfficeProduct, OfficeScanPreview, OfficeScanResult } from "@/types/office";
import { OfficeDialog, OfficeError, OfficeProductIdentity, officeNumber, officeRequest } from "./OfficeUi";

export default function OfficeLocationDialog({ inventory, onClose, onSaved, onScanned }: {
  inventory: OfficeInventory;
  onClose: () => void;
  onSaved: (message: string) => void;
  onScanned: (items: OfficeProduct[]) => void;
}) {
  const [input, setInput] = useState("");
  const [barcode, setBarcode] = useState("");
  const [camera, setCamera] = useState(false);
  const [sourceKey, setSourceKey] = useState("");
  const [destinationId, setDestinationId] = useState("");
  const [qty, setQty] = useState("1");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [addition, setAddition] = useState<{ barcode: string; product?: OfficeScanPreview } | null>(null);
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("ชิ้น");
  const [notice, setNotice] = useState("");
  const scanAttempt = useRef({ signature: "", key: "" });
  const pending = useRef(false);
  const scanInput = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ payload: string; key: string; date: string } | null>(null);
  const sources = inventory.products.filter(item => item.barcode === barcode);
  const source = sources.find(item => JSON.stringify([item.product_id, item.location_id]) === sourceKey);
  const destinations = inventory.locations.filter(location => location.location_id !== source?.location_id);
  const destination = destinations.find(location => location.location_id === destinationId);

  useEffect(() => {
    if (!camera) scanInput.current?.focus();
  }, [camera, barcode, sourceKey]);

  function selectPositions(code: string, matches: OfficeProduct[]) {
    setInput("");
    setBarcode(code);
    const only = matches.length === 1 ? matches[0] : null;
    setSourceKey(only ? JSON.stringify([only.product_id, only.location_id]) : "");
    setDestinationId("");
    setQty(String(Math.min(1, only?.quantity ?? 1)));
  }

  async function registerScan(code: string, confirmation?: { product_id: string } | { details: { sku: string; product_name: string; base_unit: string } }) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    const signature = JSON.stringify([code, confirmation]);
    if (scanAttempt.current.signature !== signature) scanAttempt.current = { signature, key: uuid() };
    try {
      const result = confirmation ? await officeRequest<OfficeScanResult>("/api/office", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ barcode: code, ...confirmation, idempotency_key: scanAttempt.current.key }),
      }) : await officeRequest<OfficeScanResult>(`/api/office?view=scan&barcode=${encodeURIComponent(code)}`);
      if (result.status === "needs_details") {
        setAddition({ barcode: code }); setSku(code); setName(""); setUnit("ชิ้น");
      } else if (result.status === "confirm") {
        setAddition({ barcode: code, product: result.product });
      } else {
        setAddition(null);
        onScanned(result.positions);
        selectPositions(code, result.positions);
        if (result.status === "added") setNotice(`เพิ่ม ${result.positions[0]?.product_name || code} เข้าออฟฟิศแล้ว 1 ${result.positions[0]?.base_unit || "ชิ้น"}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "เพิ่มสินค้าไม่สำเร็จ กรุณาลองใหม่");
    } finally {
      pending.current = false; setSaving(false);
    }
  }

  function scan(raw: string) {
    if (pending.current) return;
    const code = raw.trim();
    setCamera(false); setInput(code); setError(""); setNotice("");
    if (!hasOfficeInventoryBarcode(code)) { setError("กรุณาสแกนบาร์โค้ด 8 หรือ 13 หลัก"); return; }
    const matches = inventory.products.filter(item => item.barcode === code);
    if (matches.length) selectPositions(code, matches);
    else if (inventory.canAdd) void registerScan(code);
    else setError(`ไม่พบสินค้าบาร์โค้ด ${code} ในสต็อกออฟฟิศ`);
  }

  function resetScan() {
    setBarcode(""); setAddition(null); setInput(""); setNotice(""); setError("");
    setSourceKey(""); setDestinationId("");
    scanAttempt.current = { signature: "", key: "" };
  }

  function scanDestination(raw: string, playSound = false) {
    if (pending.current) return;
    const code = raw.trim();
    const match = source && findOfficeLocation(destinations, code);
    setCamera(false);
    setInput("");
    setDestinationId(match?.location_id ?? "");
    setError(match ? "" : code.toUpperCase() === source?.location_code.trim().toUpperCase()
      ? "ตำแหน่งปลายทางต้องต่างจากตำแหน่งปัจจุบัน"
      : `ไม่พบตำแหน่ง ${code} ในออฟฟิศ`);
    if (playSound) (match ? feedbackSuccess : feedbackError)();
  }

  async function save() {
    if (pending.current || !source || !destination) return;
    const quantity = Number(qty);
    if (!(quantity > 0 && quantity <= source.quantity)) return;
    const payload = { product_id: source.product_id, from_location_id: source.location_id, to_location_id: destination.planned_location_id ?? destination.location_id, qty: quantity };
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
      {notice && <p role="status" className="mb-3">{notice}</p>}
      {addition ? <form className="grid gap-4" onSubmit={event => {
        event.preventDefault();
        void registerScan(addition.barcode, addition.product
          ? { product_id: addition.product.product_id }
          : { details: { sku: sku.trim(), product_name: name.trim(), base_unit: unit.trim() } });
      }}>
        {addition.product ? <>
          <p>สินค้านี้ยังไม่มีในสต็อกออฟฟิศ</p>
          <OfficeProductIdentity item={addition.product} />
        </> : <>
          <p>บาร์โค้ด <strong>{addition.barcode}</strong> ยังไม่มีในทะเบียนสินค้า กรอกข้อมูลเพื่อเพิ่มเข้าออฟฟิศ</p>
          <div className="office-field"><label htmlFor="office-new-name">ชื่อสินค้า</label><input id="office-new-name" required maxLength={200} value={name} disabled={saving} onChange={e => setName(e.target.value)} /></div>
          <div className="office-field"><label htmlFor="office-new-sku">รหัสสินค้า (SKU)</label><input id="office-new-sku" required maxLength={50} value={sku} disabled={saving} onChange={e => setSku(e.target.value)} /></div>
          <div className="office-field"><label htmlFor="office-new-unit">หน่วยนับ</label><input id="office-new-unit" required maxLength={20} value={unit} disabled={saving} onChange={e => setUnit(e.target.value)} /></div>
        </>}
        <p className="office-caption">การเพิ่มนี้จะไม่ตัดสต็อกจากโกดังอื่น คุณเลือกตำแหน่งได้หลังเพิ่มสินค้า</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="office-button office-button-outline" disabled={saving} onClick={resetScan}>สแกนใหม่</button>
          <button type="submit" className="office-button office-button-dark" disabled={saving || (!addition.product && (!sku.trim() || !name.trim() || !unit.trim()))}>{saving ? "กำลังบันทึก…" : `เพิ่มเข้าออฟฟิศ 1 ${addition.product?.base_unit ?? unit.trim()}`}</button>
        </div>
      </form> : !barcode ? <>
        <label htmlFor="office-location-barcode" className="mb-2 block">สแกนบาร์โค้ดสินค้า</label>
        <BarcodeScanInput id="office-location-barcode" inputRef={scanInput} value={input} onChange={setInput} onScanSubmit={scan}
          placeholder="บาร์โค้ดสินค้า 8 หรือ 13 หลัก" isProcessing={saving} onOpenScannerModal={() => setCamera(true)} />
        {inventory.canAdd && <p className="office-caption mt-2">{saving ? "กำลังตรวจสอบสินค้า…" : "หากไม่พบสินค้าในออฟฟิศ คุณสามารถตรวจสอบและกดเพิ่มได้ที่นี่"}</p>}
      </> : <div className="grid gap-4">
        {source && <OfficeProductIdentity item={source} />}
        {sources.length === 1 && source
          ? <p>ตำแหน่งปัจจุบัน {source.location_code || "ไม่ระบุ"} · คงเหลือ {officeNumber(source.quantity)} {source.base_unit}</p>
          : <div className="office-field"><label htmlFor="office-location-source">สินค้าที่สแกนและตำแหน่งปัจจุบัน</label>
            <select id="office-location-source" value={sourceKey} required disabled={saving} onChange={e => {
              setSourceKey(e.target.value); setDestinationId(""); setInput(""); setError("");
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
          <div>
            <label htmlFor="office-target-barcode" className="mb-2 block">สแกนบาร์โค้ดตำแหน่งปลายทาง</label>
            <BarcodeScanInput id="office-target-barcode" inputRef={scanInput} value={input} disabled={saving}
              onChange={value => {
                setInput(value); setError("");
                setDestinationId(findOfficeLocation(destinations, value)?.location_id ?? "");
              }}
              placeholder="เช่น OFFICE" onScanSubmit={scanDestination} onOpenScannerModal={() => setCamera(true)} />
          </div>
          <div className="office-field"><label htmlFor="office-location-target">ตำแหน่งปลายทาง</label>
            <select id="office-location-target" value={destinationId} required disabled={saving} onChange={e => {
              setDestinationId(e.target.value); setInput(""); setError("");
            }}>
              <option value="">{destinations.length ? "หรือเลือกตำแหน่งในออฟฟิศ" : "ไม่มีตำแหน่งปลายทางให้เลือก"}</option>
              {destinations.map(loc => <option key={loc.location_id} value={loc.location_id}>
                {loc.location_code === OFFICE_LOCATION_CODE ? "OFFICE · ออฟฟิศ" : loc.location_code}
              </option>)}
            </select>
          </div>
        </>}
        <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save(); }}>
          {source && <div className="office-field"><label htmlFor="office-location-qty">จำนวน ({source.base_unit})</label>
            <input id="office-location-qty" type="number" inputMode="decimal" min="0.001" step="0.001" max={source.quantity} required disabled={saving} value={qty} onChange={e => setQty(e.target.value)} />
          </div>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="office-button office-button-outline" disabled={saving} onClick={resetScan}>สแกนใหม่</button>
            <button type="submit" className="office-button office-button-dark" disabled={saving || !source || !destination}>{saving ? "กำลังบันทึก…" : "บันทึกตำแหน่ง"}</button>
          </div>
        </form>
      </div>}
    </OfficeDialog>
    <CameraBarcodeScannerModal isOpen={camera} onClose={() => setCamera(false)} onScan={barcode ? scanDestination : scan}
      title={barcode ? "สแกนบาร์โค้ดตำแหน่งออฟฟิศ" : undefined} feedbackHandledByCaller={!!barcode} />
  </>;
}

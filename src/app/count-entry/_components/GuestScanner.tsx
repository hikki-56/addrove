"use client";

import { useRef, useState, type ReactNode } from "react";
import { v4 as uuid } from "uuid";
import { feedbackError, feedbackSuccess } from "@/client/feedback";
import BarcodeScanInput from "@/components/scanner/BarcodeScanInput";
import CameraBarcodeScannerModal from "@/components/ui/CameraBarcodeScannerModal";
import { getCountPositions } from "@/lib/stock-count-positions";
import type { ScannedCountProduct } from "@/types/count-round";
import { countComparisonLabel } from "@/lib/count-comparison";
import { matchStyle, mismatchStyle } from "@/app/(dashboard)/stock-counts/_components/LiveCountComparison";
import { errorText, sendGuestCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";

export default function GuestScanner({ warehouse, guestToken }: { warehouse: string; guestToken: string }) {
  const [product, setProduct] = useState<ScannedCountProduct>();
  const [code, setCode] = useState("");
  const [qty, setQty] = useState("1");
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<ReactNode>(null);
  const [mismatch, setMismatch] = useState<boolean | null>(null);
  const processing = useRef(false);
  const pending = useRef<{ signature: string; request: string } | null>(null);
  const scanInput = useRef<HTMLInputElement>(null);
  const positionInput = useRef<HTMLSelectElement>(null);
  const positions = product && getCountPositions(warehouse);
  function reset() {
    setProduct(undefined); setCode(""); setQty("1"); setError("");
    pending.current = null;
  }
  async function scan(raw: string, sound = false) {
    if (processing.current) return;
    processing.current = true;
    setCamera(false); setBusy(true); setError(""); setNotice("");
    try {
      if (!product) setProduct(await sendGuestCount<ScannedCountProduct>({ action: "product", product: raw }, guestToken));
      else {
        const quantity = Number(qty);
        if (!qty.trim() || !Number.isFinite(quantity) || quantity < 0 || quantity > 99999999999.999 ||
          quantity !== Number(quantity.toFixed(3))) {
          throw new Error("กรอกจำนวนตั้งแต่ 0 ขึ้นไป ทศนิยมได้ไม่เกิน 3 ตำแหน่ง");
        }
        const body = { action: "scan", product: product.product_id, shelf: raw.trim(), quantity };
        const signature = JSON.stringify(body);
        if (pending.current?.signature !== signature) pending.current = { signature, request: uuid() };
        const command = { ...body, request: pending.current.request };
        const { totals } = await sendGuestCount<{ totals: { expected: number | null; counted: number | null } | null }>(command, guestToken);
        setMismatch(totals ? totals.expected !== totals.counted : null);
        setNotice(<>
          <strong className="block">บันทึกแล้ว · {product.product_name}</strong>
          <span className="block">{raw} · {quantity} {product.base_unit}</span>
          {totals && <span className="block border-t border-current/20 pt-1 mt-1">
            ยอดโกดัง {totals.counted} / {totals.expected ?? "—"} {product.base_unit} · {countComparisonLabel(totals.expected, totals.counted)}
          </span>}
        </>);
        reset();
      }
      setCode("");
      if (sound) feedbackSuccess();
    } catch (e) {
      setError(errorText(e));
      if (sound) feedbackError();
    } finally { processing.current = false; setBusy(false); }
  }
  const barcode = product?.barcode?.trim();
  return <section className="min-w-0 space-y-5">
    <h2 className="text-xl font-bold"><label htmlFor={positions ? "count-position" : "count-scan"}>{positions ? "เลือกตำแหน่งที่ตรวจนับ" : product ? "สแกนชั้นเพื่อนับ" : "สแกนสินค้า"}</label></h2>
    {product && <div className="rounded-xl border border-m3-grey-200">
      <div className="space-y-1 rounded-t-xl bg-m3-grey-100 px-4 py-3">
        <strong className="block break-words text-base leading-snug">{product.product_name}</strong>
        <p className="break-all text-sm text-m3-grey-600">{product.sku} · {product.base_unit}</p>
      </div>
      {barcode ? <p aria-label="เลขบาร์โค้ดสินค้า" className="break-all px-4 py-2 font-mono text-sm tabular-nums text-m3-grey-600">{barcode}</p>
        : <p className="p-3 text-center text-sm text-m3-grey-600">ไม่มีบาร์โค้ด</p>}
    </div>}
    {product && <label className="grid gap-1 font-semibold">จำนวนที่นับ ({product.base_unit})
      <input type="number" inputMode="decimal" min="0" max="99999999999.999" step="0.001"
        className="w-full rounded-xl border p-3 text-2xl" value={qty} disabled={busy}
        onFocus={e => e.currentTarget.select()} onChange={e => setQty(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter") {
            e.preventDefault();
            (positionInput.current ?? scanInput.current)?.focus();
          }
        }} />
    </label>}
    {positions ? <>
      <select ref={positionInput} id="count-position" value={code} disabled={busy} onChange={e => setCode(e.target.value)}
        className="min-h-12 w-full rounded-xl border border-m3-grey-300 bg-white px-3 text-base">
        <option value="" disabled>เลือกห้องและชั้น</option>
        {positions.map(position => <option key={position} value={position}>{position}</option>)}
      </select>
      <button className="m3-btn m3-btn-dark min-h-12 w-full" disabled={busy || !code} onClick={() => scan(code)}>
        บันทึกการตรวจนับ</button>
    </> : <>
      <BarcodeScanInput inputRef={scanInput} id="count-scan" value={code} onChange={setCode} isProcessing={busy}
        onOpenScannerModal={() => setCamera(true)} isScannerOpen={camera}
        className={`[&_kbd]:inline-flex [&_input]:h-16 [&_input]:text-base ${code ? "[&_input]:pr-36" : "[&_input]:pr-28"}`}
        placeholder={product ? "บาร์โค้ดชั้นวาง…" : "บาร์โค้ดสินค้า…"} onScanSubmit={scan} />
      {code.trim() && <button className="m3-btn m3-btn-dark min-h-12 w-full" disabled={busy || !code.trim()} onClick={() => scan(code)}>{product ? "นับที่ชั้นนี้" : "ใช้รหัสนี้"}</button>}
      <CameraBarcodeScannerModal isOpen={camera} onClose={() => setCamera(false)} onScan={scan} feedbackHandledByCaller />
    </>}
    {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{error}</p>}
    {notice && <p role="status" className={mismatch === null ? "rounded-lg bg-m3-grey-100 px-3 py-2 text-sm font-semibold" : mismatch ? mismatchStyle : matchStyle}>{notice}</p>}
    {product && <button type="button" className="m3-btn m3-btn-outline min-h-11 w-full" disabled={busy} onClick={reset}>ย้อนกลับ</button>}
  </section>;
}

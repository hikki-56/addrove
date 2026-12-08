"use client";

import { useRef, useState } from "react";
import { v4 as uuid } from "uuid";
import { feedbackError, feedbackSuccess } from "@/client/feedback";
import BarcodeScanInput from "@/components/scanner/BarcodeScanInput";
import CameraBarcodeScannerModal from "@/components/ui/CameraBarcodeScannerModal";
import { M3Banner, M3ErrorBanner } from "@/components/ui/m3";
import Link from "next/link";
import type { ScannedCountProduct } from "@/types/count-round";
import { errorText, getCount, sendCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import { formatSavedNotice } from "@/app/(dashboard)/stock-counts/_lib/count-ui";
import { getCountPositions } from "@/lib/stock-count-positions";
import LiveCountComparison from "./LiveCountComparison";
import PositionPicker from "./PositionPicker";
import { countComparisonLabel } from "@/lib/count-comparison";

const STEPS = ["สินค้า", "ตำแหน่ง", "จำนวน"];

export default function CountScanner({ warehouse }: { warehouse: string }) {
  const [product, setProduct] = useState<ScannedCountProduct>();
  const [shelf, setShelf] = useState("");
  const [code, setCode] = useState("");
  const [qty, setQty] = useState("");
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeTotals, setNoticeTotals] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const processing = useRef(false);
  const pending = useRef<{ signature: string; request: string } | null>(null);
  const scanInput = useRef<HTMLInputElement>(null);

  const step = !product ? 1 : !shelf ? 2 : 3;
  const positions = step === 2 ? getCountPositions(warehouse) : undefined;

  function resetAll() {
    setProduct(undefined);
    setShelf("");
    setCode("");
    setQty("");
    setError("");
    pending.current = null;
  }

  function goBack() {
    if (step === 3) {
      setShelf("");
      setQty("");
      setError("");
      pending.current = null;
      return;
    }
    if (step === 2) {
      setProduct(undefined);
      setCode("");
      setError("");
    }
  }

  async function scan(raw: string, sound = false) {
    if (processing.current || step === 3) return;
    processing.current = true;
    setCamera(false); setBusy(true); setError(""); setNotice(""); setNoticeTotals("");
    try {
      if (!product) {
        setProduct(await getCount<ScannedCountProduct>({ warehouse, product: raw }));
      } else {
        setShelf(await getCount<string>({ warehouse, location: raw.trim() }));
        setQty("");
      }
      setCode("");
      if (sound) feedbackSuccess();
    } catch (e) {
      setError(errorText(e));
      if (sound) feedbackError();
    } finally { processing.current = false; setBusy(false); }
  }

  async function save() {
    if (!product || !shelf || processing.current) return;
    const quantity = Number(qty);
    if (!qty.trim() || !Number.isFinite(quantity) || quantity < 0 || quantity > 99999999999.999 ||
      quantity !== Number(quantity.toFixed(3))) {
      setError("กรอกจำนวนตั้งแต่ 0 ขึ้นไป ทศนิยมได้ไม่เกิน 3 ตำแหน่ง");
      return;
    }
    processing.current = true;
    setBusy(true); setError("");
    try {
      const body = {
        action: "submit", warehouse, product: product.product_id, shelf,
        quantity,
      };
      const signature = JSON.stringify(body);
      if (pending.current?.signature !== signature) pending.current = { signature, request: uuid() };
      const { totals } = await sendCount<{ totals?: { expected: number | null; counted: number | null } }>({ ...body, request: pending.current.request });
      const result = totals ? `รวมทั้งโกดัง ${totals.counted} ${product.base_unit} · ในไฟล์ ${totals.expected ?? "—"} · ${countComparisonLabel(totals.expected, totals.counted)}` : "";
      setMismatch(Boolean(totals && totals.expected !== totals.counted));
      setNotice(formatSavedNotice({ ...product, shelf_code: shelf, quantity }));
      setNoticeTotals(result);
      resetAll();
    } catch (e) {
      setError(errorText(e));
    } finally { processing.current = false; setBusy(false); }
  }

  const barcode = product?.barcode?.trim();
  const unit = product?.base_unit ?? "";
  const searching = busy && step < 3;
  return <div className="m3-card flex flex-col gap-5 p-4 sm:p-6 lg:grid lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start lg:gap-5 lg:bg-transparent lg:p-0 lg:shadow-none">
    <div className="contents lg:flex lg:flex-col lg:gap-5 lg:rounded-2xl lg:bg-white lg:p-6 lg:shadow-m3-card">
      <header className="space-y-4">
        <div aria-label={`ขั้นที่ ${step} จาก 3`} className="grid grid-cols-3 gap-2">
          {STEPS.map((name, i) => <div key={name} className="min-w-0 space-y-1.5">
            <span aria-hidden="true" className={`block h-1 rounded-full ${i + 1 <= step ? "bg-m3-primary" : "bg-m3-grey-200"}`} />
            <span aria-hidden="true" className={`block text-xs font-semibold ${i + 1 === step ? "text-m3-grey-800" : "text-m3-grey-500"}`}>{i + 1} · {name}</span>
          </div>)}
        </div>
        <h2 className="text-xl font-bold text-m3-grey-800">
          {step === 1 ? <label htmlFor="count-scan">สแกนสินค้า</label>
            : positions ? <label htmlFor="count-position">เลือกตำแหน่งที่ตรวจนับ</label>
            : step === 2 ? <label htmlFor="count-scan">สแกนตำแหน่ง</label>
            : "กรอกจำนวนที่นับได้"}
        </h2>
      </header>

      {notice && step === 1 && (
        <M3Banner role="status" tone={mismatch ? "error" : "success"} title={notice}>
          {noticeTotals ? <span className="tabular-nums break-words">{noticeTotals}</span> : null}
        </M3Banner>
      )}

      {product && (
        <div className="overflow-hidden rounded-xl bg-m3-grey-100">
          <div className="space-y-1 px-4 py-3">
            <strong className="block break-words text-base leading-snug text-m3-grey-800">{product.product_name}</strong>
            <p className="break-all text-sm text-m3-grey-600">{product.sku} · {product.base_unit}</p>
          </div>
          <div className="bg-white">
            {barcode
              ? <p aria-label="เลขบาร์โค้ดสินค้า" className="break-all px-3 py-4 text-center font-mono text-[28px] font-bold leading-tight tabular-nums text-m3-grey-800 sm:text-4xl">{barcode}</p>
              : <p className="p-3 text-center text-sm text-m3-grey-600">ไม่มีบาร์โค้ด</p>}
            {shelf && (
              <p className="flex items-center gap-1.5 border-t border-m3-grey-200 px-4 py-2.5 text-sm font-semibold text-m3-grey-800">
                <svg aria-hidden="true" className="size-4 shrink-0 text-m3-primary" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z" />
                </svg>
                ตำแหน่ง <span className="tabular-nums">{shelf}</span>
              </p>
            )}
          </div>
        </div>
      )}

      {positions && <PositionPicker positions={positions} disabled={busy} onPick={position => void scan(position)} />}
      {step < 3 && !positions && (
        <BarcodeScanInput
          inputRef={scanInput}
          id="count-scan"
          value={code}
          onChange={setCode}
          isProcessing={busy}
          placeholder={step === 2 ? "พิมพ์หรือสแกนรหัสตำแหน่ง" : "พิมพ์หรือสแกนรหัสสินค้า"}
          onScanSubmit={scan}
          onOpenScannerModal={() => setCamera(true)}
          isScannerOpen={camera}
        />
      )}
      {searching && !positions && (
        <p role="status" className="flex items-center gap-2 text-sm font-semibold text-m3-grey-600">
          <span aria-hidden="true" className="inline-block size-4 animate-spin rounded-full border-2 border-m3-primary border-r-transparent" />
          {step === 2 ? "กำลังค้นหาตำแหน่ง…" : "กำลังค้นหาสินค้า…"}
        </p>
      )}

      {step === 3 && product && (
        <label className="grid gap-1.5 text-sm font-semibold text-m3-grey-800">จำนวนที่นับได้ ({unit})
          <span className="relative block">
            <input type="number" inputMode="decimal" min="0" max="99999999999.999" step="0.001"
              className="h-14 w-full rounded-lg border border-[rgba(145,158,171,0.32)] bg-white px-3 pr-16 text-2xl font-semibold tabular-nums text-m3-grey-800 outline-none [appearance:textfield] focus:border-m3-grey-800 focus:ring-1 focus:ring-m3-grey-800 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              value={qty} disabled={busy}
              onFocus={e => e.currentTarget.select()} onChange={e => setQty(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} />
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-sm font-semibold text-m3-grey-500">{unit}</span>
          </span>
        </label>
      )}

      <CameraBarcodeScannerModal isOpen={camera} onClose={() => setCamera(false)} onScan={scan} feedbackHandledByCaller />
      {error && <M3ErrorBanner message={error} />}

      <div className="order-last sticky bottom-0 z-10 -mx-4 -mb-4 border-t border-[rgba(145,158,171,0.2)] bg-white/95 px-4 pb-4 pt-3 sm:-mx-6 sm:-mb-6 sm:px-6 sm:pb-6 lg:static lg:order-none lg:m-0 lg:border-0 lg:bg-transparent lg:p-0 lg:pt-1">
        <div className="flex gap-2.5">
          {step === 1
            ? <Link className="m3-btn m3-btn-outline h-12 shrink-0 px-5" href="/dashboard">กลับหน้าหลัก</Link>
            : <button type="button" className={`m3-btn m3-btn-outline h-12 ${positions ? "w-full" : "shrink-0 px-5"}`} disabled={busy} onClick={goBack}>ย้อนกลับ</button>}
          {step < 3 && !positions && (
            <button type="button" className="m3-btn m3-btn-outline h-12 flex-1 disabled:opacity-48" disabled={busy || !code.trim()} onClick={() => scan(code)}>
              ใช้รหัสนี้
            </button>
          )}
          {step === 3 && product && (
            <button type="button" className="m3-btn m3-btn-primary h-[52px] flex-1 text-base shadow-[0_8px_16px_rgba(0,167,111,0.24)] disabled:opacity-48 disabled:shadow-none" disabled={busy || !qty.trim()} onClick={() => void save()}>
              ยืนยัน
            </button>
          )}
        </div>
      </div>
    </div>

    {product
      ? <aside className="border-t border-dashed border-[rgba(145,158,171,0.32)] pt-4 lg:rounded-2xl lg:border-0 lg:bg-white lg:p-6 lg:shadow-m3-card">
        <LiveCountComparison key={product.product_id} warehouse={warehouse} product={product} quantity={qty} expandShelves={step === 3} />
      </aside>
      : <aside className="hidden space-y-3 lg:block lg:rounded-2xl lg:bg-white lg:p-6 lg:shadow-m3-card">
        <h3 className="text-sm font-bold text-m3-grey-800">ยอดรวมสินค้าทุกชั้นในโกดัง</h3>
        <p className="rounded-xl border border-dashed border-[rgba(145,158,171,0.32)] px-6 py-12 text-center text-sm font-semibold text-m3-grey-600">สแกนสินค้าเพื่อดูยอดเทียบไฟล์</p>
      </aside>}
  </div>;
}

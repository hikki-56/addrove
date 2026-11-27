"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { matchesOfficeSearch } from "@/lib/office";
import type { OfficeProduct } from "@/types/office";
import type {
  OfficeCutLineStatus,
  OfficeCutPreview,
} from "@/types/office-stock-cut";
import { OfficeError, OfficeProductIdentity, OfficeSearch, officeNumber, officeRequest } from "@/features/office/components/OfficeUi";
import "@/features/office/components/office.css";

const endpoint = "/api/office/stock-cuts";
type Selection = { product: OfficeProduct; quantity: string };

const lineStatusLabel: Record<OfficeCutLineStatus, string> = {
  ok: "พร้อมตัด",
  unmatched: "ไม่พบสินค้า",
  ambiguous: "รหัสซ้ำ",
  unit_mismatch: "หน่วยไม่ตรง",
  insufficient: "สต็อกไม่พอ",
  already_cut: "ตัดแล้ว",
};

function statusClass(status: string): string {
  if (status === "ok") return "text-green-800";
  if (status === "already_cut") return "text-m3-grey-600";
  return "text-red-700";
}

async function postOfficeFile<T>(url: string, file: File): Promise<T> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch(url, { method: "POST", body, cache: "no-store" });
  const payload = await response.json() as { success?: boolean; message?: string; data?: T };
  if (!response.ok || !payload.success) {
    const error = new Error(payload.message || "โหลดข้อมูลไม่สำเร็จ กรุณาลองใหม่") as Error & { preview?: T };
    if (payload.data) error.preview = payload.data;
    throw error;
  }
  return payload.data as T;
}

export default function OfficeStockCutsPage() {
  const [products, setProducts] = useState<OfficeProduct[]>([]);
  const [selections, setSelections] = useState<Selection[]>([]);
  const [search, setSearch] = useState("");
  const [note, setNote] = useState("");
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<OfficeCutPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const sending = useRef(false);
  const request = useRef({ signature: "", key: "" });

  useEffect(() => {
    const controller = new AbortController();
    officeRequest<OfficeProduct[]>(endpoint, { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setProducts(rows); })
      .catch((err: Error) => { if (!controller.signal.aborted) setLoadError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [version]);

  function refresh() {
    setLoading(true);
    setLoadError("");
    setVersion(current => current + 1);
  }

  async function loadPreview(nextFile: File) {
    setPreviewing(true);
    setError("");
    setReceipt("");
    try {
      setPreview(await postOfficeFile<OfficeCutPreview>(`${endpoint}/preview`, nextFile));
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : "อ่านไฟล์ไม่สำเร็จ กรุณาลองอีกครั้ง");
    } finally {
      setPreviewing(false);
    }
  }

  async function confirmFile() {
    if (!file || sending.current || !preview || preview.blocked || preview.pending_count === 0) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await postOfficeFile<{ preview: OfficeCutPreview; documents: Array<{ document_no: string }> }>(`${endpoint}/import`, file);
      setPreview(result.preview);
      setReceipt(`ตัดสต็อกแล้ว ${result.documents.length} ใบ`);
      setFile(null);
      refresh();
    } catch (err) {
      const failed = err as Error & { preview?: OfficeCutPreview };
      if (failed.preview) setPreview(failed.preview);
      setError(failed.message || "ตัดสต็อกไม่สำเร็จ กรุณาลองอีกครั้ง");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !selections.length) return;
    const lines = selections.map(({ product, quantity }) => ({ product_id: product.product_id, quantity: Number(quantity) }));
    const payload = { lines, note: note.trim() };
    const signature = JSON.stringify(payload);
    if (signature !== request.current.signature) request.current = { signature, key: crypto.randomUUID() };
    sending.current = true;
    setBusy(true);
    setError("");
    setReceipt("");
    try {
      const doc = await officeRequest<{ document_no: string }>(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idempotency_key: request.current.key }),
      });
      setReceipt(`ตัดสต็อกแล้ว ${lines.length} รายการ · เอกสาร ${doc.document_no}`);
      setSelections([]);
      setNote("");
      setSearch("");
      request.current = { signature: "", key: "" };
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "ตัดสต็อกไม่สำเร็จ กรุณาลองอีกครั้ง");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const selectedIds = new Set(selections.map(row => row.product.product_id));
  const available = products.filter(product => !selectedIds.has(product.product_id) && matchesOfficeSearch(product, search));
  const confirmDisabled = busy || previewing || !file || !preview || preview.blocked || preview.pending_count === 0;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header>
        <h1 className="text-2xl font-bold text-m3-primary-dark">ตัดสต็อกสำนักงานใหญ่</h1>
      </header>
      {receipt && <p role="status" className="rounded-xl bg-green-50 p-4 text-green-800">{receipt}</p>}
      {loadError && <OfficeError message={loadError} retry={refresh} />}

      <section className="space-y-4 rounded-2xl bg-white p-4 shadow-sm sm:p-6">
        <h2 className="font-bold">อัปโหลดไฟล์ใบกำกับสินค้า</h2>
        <label className="block text-sm font-semibold">ไฟล์ CSV หรือ Excel
          <input type="file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="mt-2 block w-full text-sm font-normal"
            onChange={(event) => {
              const next = event.target.files?.[0] ?? null;
              setFile(next);
              setPreview(null);
              setReceipt("");
              setError("");
              if (next) void loadPreview(next);
            }} />
        </label>
        {previewing && <p className="text-sm text-m3-grey-600">กำลังอ่านไฟล์…</p>}
        {preview && (
          <div className="space-y-4">
            <p className="text-sm font-semibold">
              {preview.invoices.length} ใบ
              {preview.already_cut_count > 0 ? ` · ตัดแล้ว ${preview.already_cut_count} ใบ` : ""}
              {preview.pending_count > 0 ? ` · พร้อมตัด ${preview.pending_count} ใบ` : ""}
              {preview.blocked ? ` · ติดปัญหา ${preview.blocker_count} รายการ` : ""}
            </p>
            <div className="max-h-[32rem] space-y-4 overflow-y-auto">
              {preview.invoices.map((invoice) => (
                <article key={invoice.invoice_no} className="rounded-xl border border-m3-grey-200 p-3">
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="font-bold">{invoice.invoice_no} · {invoice.customer || "-"}</h3>
                    <span className={`text-sm font-semibold ${statusClass(invoice.status)}`}>
                      {invoice.status === "already_cut" ? `ตัดแล้ว${invoice.document_no ? ` · ${invoice.document_no}` : ""}` : invoice.status === "blocked" ? "ติดปัญหา" : "พร้อมตัด"}
                    </span>
                  </div>
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="text-m3-grey-600">
                        <th className="py-1 font-medium">รหัส</th>
                        <th className="py-1 font-medium">สินค้า</th>
                        <th className="py-1 font-medium">จำนวน</th>
                        <th className="py-1 font-medium">คงเหลือ</th>
                        <th className="py-1 font-medium">สถานะ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoice.lines.map((line) => (
                        <tr key={`${invoice.invoice_no}-${line.code}`} className="border-t border-m3-grey-100">
                          <td className="py-1.5 align-top">{line.code}</td>
                          <td className="py-1.5 align-top">{line.product_name || line.desc}</td>
                          <td className="py-1.5 align-top whitespace-nowrap">{officeNumber(line.qty)} {line.unit}</td>
                          <td className="py-1.5 align-top whitespace-nowrap">{line.product_id ? `${officeNumber(line.office_qty)}${line.base_unit ? ` ${line.base_unit}` : ""}` : "-"}</td>
                          <td className={`py-1.5 align-top font-semibold ${statusClass(line.status)}`}>{lineStatusLabel[line.status]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </article>
              ))}
            </div>
            <button type="button" disabled={confirmDisabled} onClick={() => void confirmFile()}
              className="office-button office-button-dark disabled:opacity-50">
              {busy ? "กำลังบันทึก…" : preview.blocked ? "ยังตัดไม่ได้" : preview.pending_count === 0 ? "ตัดครบแล้ว" : "ยืนยันตัดสต็อก"}
            </button>
          </div>
        )}
        {error && <OfficeError message={error} />}
      </section>

      <form onSubmit={submit}>
        <fieldset disabled={busy || loading || Boolean(loadError)} className="space-y-5">
          <section className="rounded-2xl bg-white p-4 shadow-sm sm:p-6">
            <h2 className="mb-3 font-bold">ตัดทีละรายการ</h2>
            <OfficeSearch value={search} onChange={setSearch} />
            <ul className="mt-3 max-h-72 divide-y divide-m3-grey-200 overflow-y-auto">
              {available.map(product => <li key={product.product_id}>
                <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 py-3 text-left"
                  aria-label={`เพิ่ม ${product.product_name} ${product.barcode}`}
                  onClick={() => setSelections(rows => [...rows, { product, quantity: String(Math.min(1, product.quantity)) }])}>
                  <OfficeProductIdentity item={product} search={search} />
                  <span className="text-sm">คงเหลือ {officeNumber(product.quantity)} {product.base_unit} <b className="ml-2">+ เพิ่ม</b></span>
                </button>
              </li>)}
            </ul>
            {(loading || (!available.length && !loadError)) && <p className="py-3 text-sm text-m3-grey-600">
              {loading ? "กำลังโหลดยอดคงเหลือ…" : "ไม่มีสินค้าที่ตรงกับเงื่อนไขให้เลือกเพิ่ม"}
            </p>}
          </section>
          <section className="space-y-4 rounded-2xl bg-white p-4 shadow-sm sm:p-6">
            <h2 className="font-bold">รายการที่จะตัดสต็อก ({selections.length})</h2>
            {selections.map(({ product, quantity }) => <div key={product.product_id} className="flex flex-wrap items-center justify-between gap-3 border-b border-m3-grey-200 pb-3">
              <OfficeProductIdentity item={product} />
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <label>จำนวน <input type="number" inputMode="decimal" min="0.001" max={product.quantity} step="0.001" required
                  aria-label={`จำนวน ${product.product_name}`} value={quantity}
                  className="w-20 rounded-lg border border-m3-grey-300 px-2 py-1.5"
                  onChange={event => {
                    const value = event.target.value;
                    setSelections(rows => rows.map(row => row.product.product_id === product.product_id ? { ...row, quantity: value } : row));
                  }} /> {product.base_unit}</label>
                <button type="button" aria-label={`ลบ ${product.product_name}`} className="px-2 py-1.5 text-red-700"
                  onClick={() => setSelections(rows => rows.filter(row => row.product.product_id !== product.product_id))}>ลบ</button>
              </div>
            </div>)}
            <label className="block text-sm font-semibold">หมายเหตุ (ถ้ามี)
              <textarea value={note} onChange={event => setNote(event.target.value)} maxLength={500} rows={2}
                className="mt-2 block w-full rounded-xl border border-m3-grey-300 p-3 font-normal" />
            </label>
            <button type="submit" disabled={!selections.length || busy} className="office-button office-button-dark disabled:opacity-50">
              {busy ? "กำลังบันทึก…" : "ยืนยันตัดสต็อก"}
            </button>
          </section>
        </fieldset>
      </form>
    </div>
  );
}

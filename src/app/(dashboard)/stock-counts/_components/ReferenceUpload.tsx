import { useEffect, useRef, useState } from "react";
import { SolarClipboardList, SolarInboxIn } from "@/components/icons";
import { M3ErrorBanner } from "@/components/ui/m3";
import { errorText, getCount, sendCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import { countEntryUrl } from "@/app/(dashboard)/stock-counts/_lib/count-ui";
import { readReferenceFile } from "@/app/(dashboard)/stock-counts/_lib/reference-file";
import type { CountReferenceFile } from "@/types/count-round";

export default function ReferenceUpload({ warehouse, name, onImported, onReference }: {
  onReference?: () => void;
  warehouse: string; name: string; onImported: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<CountReferenceFile | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [qr, setQr] = useState<{ url: string; image: string }>();
  const [qrBusy, setQrBusy] = useState(false);
  async function showQr() {
    setQrBusy(true); setError("");
    try {
      const [{ path }, encoder] = await Promise.all([
        getCount<{ path: string }>({ warehouse, invite: "1" }), import("qrcode"),
      ]);
      const url = countEntryUrl(path, window.location.origin);
      setQr({ url, image: await encoder.toDataURL(url, { width: 512, margin: 4 }) });
    } catch (e) { setError(errorText(e)); } finally { setQrBusy(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.hidden) return;
      getCount<CountReferenceFile | null>({ warehouse, reference: "1" }, controller.signal)
        .then(next => {
          setFile(current => current && current.id >= (next?.id ?? 0) ? current : next);
          setLoadError("");
        }).catch(e => { if (!controller.signal.aborted) setLoadError(errorText(e)); });
    };
    refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [warehouse]);

  async function upload(selected: File) {
    setBusy(true); setError("");
    try {
      const rows = await readReferenceFile(selected);
      const saved = await sendCount<CountReferenceFile>({ action: "reference", warehouse, name: selected.name, rows });
      setFile(current => current && current.id > saved.id ? current : saved);
      setLoadError("");
      onImported();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return <section aria-label={name} className="m3-card space-y-3 border border-dashed border-m3-grey-300 p-4"
    onDragOver={event => event.preventDefault()}
    onDrop={event => {
      event.preventDefault();
      if (busy) return;
      if (event.dataTransfer.files.length !== 1) { setError("กรุณาวางครั้งละหนึ่งไฟล์ต่อโกดัง"); return; }
      void upload(event.dataTransfer.files[0]);
    }}>
    <div className="flex items-center gap-3">
      <span className={`flex size-11 shrink-0 items-center justify-center rounded-xl ${file ? "bg-[rgba(0,167,111,0.12)] text-m3-primary" : "bg-m3-grey-200 text-m3-grey-500"}`}>
        <SolarClipboardList size={22} />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-xs font-semibold text-m3-grey-500">ไฟล์เทียบยอด · {name}</h3>
        {file && <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="break-all text-sm font-bold text-m3-grey-800">{file.file_name}</span>
          <span className="text-xs tabular-nums text-m3-grey-600">{file.row_count.toLocaleString()} รายการ</span>
        </p>}
        {file === null && <p className="text-sm font-bold text-m3-grey-800">ยังไม่มีไฟล์เทียบยอดสำหรับโกดังนี้</p>}
        {file === undefined && <p className="text-sm text-m3-grey-500">กำลังโหลด…</p>}
      </div>
    </div>
    {!!file?.unmatched_count && <p><span className="m3-label m3-label-warning tabular-nums">{file.unmatched_count.toLocaleString()} รายการไม่พบในระบบ</span> <span className="text-xs text-m3-grey-500">จะจับคู่เมื่อสแกน</span></p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className="m3-btn m3-btn-outline h-10 gap-1.5 px-3.5" disabled={busy} onClick={() => input.current?.click()}>
        <SolarInboxIn size={18} /><span>{busy ? "กำลังนำเข้า…" : "นำเข้าไฟล์เทียบยอด"}</span>
      </button>
      {file && onReference && <button type="button" className="m3-btn m3-btn-outline h-10 px-3.5"
        disabled={busy} onClick={onReference}>แก้ยอดในไฟล์</button>}
      <input ref={input} type="file" className="hidden" accept=".xlsx,.csv" aria-label="ไฟล์เทียบยอด" onChange={e => {
        const selected = e.target.files?.[0];
        e.target.value = "";
        if (selected) void upload(selected);
      }} />
      <button type="button" className="m3-btn m3-btn-outline h-10 px-3.5" disabled={qrBusy}
        onClick={() => qr ? setQr(undefined) : void showQr()}>{qr ? "ซ่อน QR" : "แสดง QR เข้าตรวจนับ"}</button>
    </div>
    {qr && <div className="grid justify-items-start gap-2 text-sm">
      <img src={qr.image} width={200} height={200} alt={`QR เข้าตรวจนับ ${name}`} />
      <a className="underline" href={qr.image} download={`ตรวจนับ-${name}.png`}>ดาวน์โหลด QR</a>
      <a className="underline" href={qr.url} target="_blank" rel="noreferrer">เปิดหน้าผู้ตรวจนับ</a>
    </div>}
    {(error || loadError) && <M3ErrorBanner message={error || loadError} />}
  </section>;
}

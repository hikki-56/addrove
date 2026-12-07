import { useEffect, useRef, useState } from "react";
import { errorText, getCount, sendCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import { readReferenceFile } from "@/app/(dashboard)/stock-counts/_lib/reference-file";
import type { CountReferenceFile } from "@/types/count-round";

export default function ReferenceUpload({ warehouse, name, onImported }: {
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
      const url = new URL(path, window.location.origin).href;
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
  return <section aria-label={name} className="m3-card space-y-2 border border-dashed border-m3-grey-300 p-4"
    onDragOver={event => event.preventDefault()}
    onDrop={event => {
      event.preventDefault();
      if (busy) return;
      if (event.dataTransfer.files.length !== 1) { setError("กรุณาวางครั้งละหนึ่งไฟล์ต่อโกดัง"); return; }
      void upload(event.dataTransfer.files[0]);
    }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">{name}</h3>
      <button type="button" className="m3-btn m3-btn-outline min-h-11" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "กำลังนำเข้า…" : "นำเข้าไฟล์เทียบยอด"}
      </button>
      <input ref={input} type="file" className="hidden" accept=".xlsx,.csv" aria-label="ไฟล์เทียบยอด" onChange={e => {
        const selected = e.target.files?.[0];
        e.target.value = "";
        if (selected) void upload(selected);
      }} />
    </div>
    {file && <p className="break-all text-sm">กำลังใช้ {file.file_name} · {file.row_count.toLocaleString()} รายการ</p>}
    {!!file?.unmatched_count && <p className="text-amber-800">{file.unmatched_count.toLocaleString()} รายการไม่พบในระบบ จะจับคู่เมื่อสแกน</p>}
    {file === null && <p className="text-sm">ยังไม่มีไฟล์เทียบยอดสำหรับโกดังนี้</p>}
    <button type="button" className="m3-btn m3-btn-outline min-h-11" disabled={qrBusy}
      onClick={() => qr ? setQr(undefined) : void showQr()}>{qr ? "ซ่อน QR" : "แสดง QR เข้าตรวจนับ"}</button>
    {qr && <div className="grid justify-items-start gap-2">
      <img src={qr.image} width={200} height={200} alt={`QR เข้าตรวจนับ ${name}`} />
      <a className="underline" href={qr.image} download={`ตรวจนับ-${name}.png`}>ดาวน์โหลด QR</a>
      <a className="underline" href={qr.url} target="_blank" rel="noreferrer">เปิดหน้าผู้ตรวจนับ</a>
    </div>}
    {(error || loadError) && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error || loadError}</p>}
  </section>;
}

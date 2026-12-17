"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { usePollingWhenVisible } from "@/hooks/use-visibility-polling";
import type { CountReportEntry, DailyCountReport } from "@/types/count-round";
import { countComparisonKind, countComparisonLabel, type CountComparisonKind } from "@/lib/count-comparison";
import { matchesBarcodeLast4 } from "@/lib/barcode-utils";
import { downloadCounts, errorText, getCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import { SolarClipboardList, SolarMagnifier, SolarRefresh } from "@/components/icons";
import { M3Empty, M3ErrorBanner, M3ErrorState, M3Field, M3Skeleton, M3StatTile, m3Cls } from "@/components/ui/m3";

import { CountActions, type EntryHandler } from "./EditCountDialog";

import type { ReferenceHandler } from "./EditReferenceDialog";

type Props = { onReference?: ReferenceHandler; version: number; onEdit?: EntryHandler; warehouse: string; warehouseName: string; selector?: ReactNode };
type Total = DailyCountReport["totals"][number];
type Tab = "cmp" | "ent";
type Filter = "all" | CountComparisonKind;

const KIND_LABEL: Record<CountComparisonKind, string> = {
  match: "m3-label-success", short: "m3-label-error", over: "m3-label-warning", none: "m3-label-default", nofile: "m3-label-info",
};
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "ทั้งหมด" }, { key: "short", label: "ขาด" }, { key: "over", label: "เกิน" },
  { key: "none", label: "ยังไม่ได้นับ" }, { key: "nofile", label: "ไม่พบในไฟล์" }, { key: "match", label: "ตรงกับไฟล์" },
];
const LIST = "divide-y divide-dashed divide-[rgba(145,158,171,0.2)]";
const MARK = "rounded bg-[rgba(255,171,0,0.24)] px-0.5 text-m3-grey-800";

function timeLabel(date: string) {
  return new Date(date).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** ไฮไลต์คำค้น; ค้นหา 4 หลักจะไฮไลต์ท้ายบาร์โค้ด */
function Hl({ text, q, barcode = false }: { text: string; q: string; barcode?: boolean }) {
  const needle = q.trim();
  if (!needle || !text) return <>{text}</>;
  if (barcode && /^\d{4}$/.test(needle)) {
    return text.endsWith(needle) ? <>{text.slice(0, -4)}<mark className={MARK}>{needle}</mark></> : <>{text}</>;
  }
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark className={MARK}>{text.slice(at, at + needle.length)}</mark>{text.slice(at + needle.length)}</>;
}

const num = (value: number | null) => value === null ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: 3 });

function includes(value: string | null | undefined, q: string) {
  return !!value && value.toLowerCase().includes(q);
}

function CompareChip({ expected, counted }: { expected: number | null; counted: number | null }) {
  return <span className={`m3-label tabular-nums ${KIND_LABEL[countComparisonKind(expected, counted)]}`}>{countComparisonLabel(expected, counted)}</span>;
}

export default function RoundWorkspace({ warehouse, warehouseName, selector, onEdit, onReference, version: updateVersion }: Props) {
  const [date, setDate] = useState(() => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" }));
  // ผลที่โหลดมาผูกกับวันที่ที่ขอ — เปลี่ยนวันที่แล้วจะไม่เห็นผลของวันก่อนหน้า (เหมือน remount ด้วย key เดิม)
  const [loaded, setLoaded] = useState<{ date: string; version: number; data: DailyCountReport }>();
  const report = loaded?.date === date ? loaded.data : undefined;
  const entries = report?.entries;
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [tab, setTab] = useState<Tab>("cmp");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const version = useRef(0);
  const refresh = useCallback(async () => {
    if (!date) return;
    const current = ++version.current;
    try {
      const data = await getCount<DailyCountReport>({ warehouse, date, comparison: "1" });
      if (current === version.current) { setLoaded({ date, version: updateVersion, data }); setError(""); }
    } catch (e) { if (current === version.current) setError(errorText(e)); }
  }, [warehouse, date, updateVersion]);
  usePollingWhenVisible(refresh, 5000);

  async function download() {
    if (!report) return;
    setExporting(true);
    try {
      await downloadCounts(report.entries, warehouseName, date, report);
    } catch (e) { setError(errorText(e)); }
    finally { setExporting(false); }
  }

  const barcodes = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of entries ?? []) if (row.barcode && !map.has(row.product_id)) map.set(row.product_id, row.barcode);
    return map;
  }, [entries]);
  const totals = useMemo(() => report?.totals ?? [], [report]);
  const kinds = useMemo(() => {
    const count: Record<Filter, number> = { all: totals.length, match: 0, short: 0, over: 0, none: 0, nofile: 0 };
    for (const row of totals) count[countComparisonKind(row.expected, row.counted)]++;
    return count;
  }, [totals]);

  const q = query.trim().toLowerCase();
  const shownTotals = useMemo(() => totals.filter(row => {
    if (filter !== "all" && countComparisonKind(row.expected, row.counted) !== filter) return false;
    if (!q) return true;
    const barcode = barcodes.get(row.product_id);
    return matchesBarcodeLast4(q, barcode, row.sku) || includes(row.sku, q) || includes(row.product_name, q) || (!/^\d{4}$/.test(q) && includes(barcode, q));
  }), [totals, filter, q, barcodes]);
  const shownEntries = useMemo(() => (entries ?? []).filter(row => !q
    || includes(row.shelf_code, q) || includes(row.sku, q) || includes(row.product_name, q) || includes(row.counter_name, q)
    || matchesBarcodeLast4(q, row.barcode ?? undefined, row.sku) || (!/^\d{4}$/.test(q) && includes(row.barcode, q))), [entries, q]);

  const loading = !report && !error;
  const ready = !!report;
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });
  const editFile = onReference && date === today
    ? (product: string) => onReference({ warehouse, warehouseName, product }) : undefined;
  const hasFile = !!report?.reference;
  const reference = report?.reference;

  return <div className="w-full min-w-0 space-y-4 lg:space-y-5">
    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:gap-3">
      {selector && <div className="w-full lg:w-56">{selector}</div>}
      <div className="flex items-center gap-2 lg:contents">
        <M3Field label="วันที่บันทึก" className="min-w-0 flex-1 lg:w-44 lg:flex-none">
          <input type="date" value={date} onChange={e => { setDate(e.target.value); setError(""); }}
            className={`${m3Cls.input} h-12 tabular-nums`} />
        </M3Field>
        <div className="flex items-center gap-2 lg:ml-auto">
          <button type="button" className="m3-btn m3-btn-outline size-12 shrink-0 p-0" onClick={refresh} aria-label="โหลดล่าสุด"><SolarRefresh size={20} /></button>
          <button type="button" className="m3-btn m3-btn-dark h-12 px-4 disabled:opacity-48" disabled={loaded?.version !== updateVersion || (!entries?.length && !report?.reference) || exporting} onClick={download}>ดาวน์โหลด Excel</button>
        </div>
      </div>
    </div>

    {error && report && <M3ErrorBanner message={error} />}

    {ready && <div className="m3-card flex items-center gap-3 p-4 lg:pl-5">
      <span className={`flex size-11 shrink-0 items-center justify-center rounded-xl ${hasFile ? "bg-[rgba(0,167,111,0.12)] text-m3-primary" : "bg-m3-grey-200 text-m3-grey-500"}`}>
        <SolarClipboardList size={22} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-xs text-m3-grey-500">ไฟล์เทียบยอด · {warehouseName}</div>
        {reference
          ? <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="break-all text-sm font-bold text-m3-grey-800">{reference.file_name}</span>
            <span className="text-xs tabular-nums text-m3-grey-600">{reference.row_count.toLocaleString()} รายการ</span>
          </div>
          : <div className="text-sm font-bold text-m3-grey-800">ยังไม่มีไฟล์เทียบยอดสำหรับโกดังนี้</div>}
      </div>
      {!!reference?.unmatched_count && <span className="m3-label m3-label-warning shrink-0 tabular-nums">{reference.unmatched_count.toLocaleString()} รายการไม่พบในระบบ</span>}
    </div>}

    {loading && <div className="grid grid-cols-2 gap-2 lg:grid-cols-5 lg:gap-3" aria-hidden="true">
      {[0, 1, 2, 3, 4].map(i => <div key={i} className="h-[76px] animate-pulse rounded-lg bg-m3-grey-100" />)}
    </div>}
    {hasFile && <div role="group" aria-label="สรุปผลเทียบยอด"
      className="grid grid-cols-2 gap-2 rounded-2xl bg-white p-2 shadow-m3-card [&>*:first-child]:col-span-2 lg:grid-cols-5 lg:gap-3 lg:bg-transparent lg:p-0 lg:shadow-none lg:[&>*:first-child]:col-span-1">
      <M3StatTile size="lg" tone="grey" label="สินค้าในไฟล์" value={totals.filter(r => r.expected !== null).length.toLocaleString()} unit="รายการ" />
      <M3StatTile size="lg" tone="primary" label="ตรงกับไฟล์" value={kinds.match.toLocaleString()} />
      <M3StatTile size="lg" tone="error" label="ขาด" value={kinds.short.toLocaleString()} />
      <M3StatTile size="lg" tone="warning" label="เกิน" value={kinds.over.toLocaleString()} />
      <M3StatTile size="lg" tone="grey" label="ยังไม่ได้นับ" value={kinds.none.toLocaleString()} />
    </div>}

    <section className="m3-card overflow-hidden" aria-label="ผลตรวจนับสต็อก">
      <nav role="tablist" className="flex gap-6 border-b border-[rgba(145,158,171,0.2)] px-4 sm:gap-8 sm:px-6">
        {([["cmp", "เทียบยอด", ready ? totals.length : null], ["ent", "รายการนับ", ready ? entries?.length ?? 0 : null]] as const).map(([key, text, count]) => {
          const active = tab === key;
          return <button key={key} type="button" role="tab" aria-selected={active} onClick={() => setTab(key)}
            className={`relative flex h-12 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-[13px] font-semibold after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full sm:h-14 sm:text-sm ${active ? "text-m3-grey-800 after:bg-m3-grey-800" : "text-m3-grey-600"}`}>
            <span>{text}</span>
            {count !== null && <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs font-bold tabular-nums ${active ? "bg-m3-grey-800 text-white" : "bg-m3-grey-200 text-m3-grey-600"}`}>{count}</span>}
          </button>;
        })}
      </nav>

      {error && !report && <div className="p-4 sm:p-6"><M3ErrorState title={error} retryLabel="ลองใหม่" onRetry={refresh} /></div>}
      {loading && <M3Skeleton rows={6} label="กำลังโหลดผลตรวจนับ…" />}

      {ready && (tab === "cmp" ? (hasFile
        ? <>
          <div className="flex flex-col gap-3 px-4 pb-3 pt-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
            <SearchBox value={query} onChange={setQuery} placeholder="ค้นหา รหัสสินค้า / ชื่อ / บาร์โค้ด (4 ตัวท้าย)" />
            {(q || filter !== "all") && <div className="flex shrink-0 items-center gap-2 text-sm text-m3-grey-600">
              {/^\d{4}$/.test(q) && <span className="m3-label m3-label-info tabular-nums">ท้ายบาร์โค้ด {q}</span>}
              <span>พบ <b className="font-bold tabular-nums text-m3-grey-800">{shownTotals.length}</b> จาก {totals.length} รายการ</span>
            </div>}
          </div>
          <div className="px-4 pb-4 sm:px-6">
            <div className="flex gap-2 overflow-x-auto" role="group" aria-label="กรองผลเทียบยอด">
              {FILTERS.map(item => {
                const active = filter === item.key;
                return <button key={item.key} type="button" aria-pressed={active} onClick={() => setFilter(item.key)}
                  className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold ${active ? "bg-m3-grey-800 text-white" : "border border-[rgba(145,158,171,0.32)] bg-white text-m3-grey-700"}`}>
                  {item.label}<span className={`tabular-nums ${active ? "opacity-72" : "text-m3-grey-500"}`}>{kinds[item.key]}</span>
                </button>;
              })}
            </div>
          </div>
          {shownTotals.length === 0
            ? <div className="p-4 pt-0 sm:p-6 sm:pt-0"><NoResult q={q} onClear={() => { setQuery(""); setFilter("all"); }} /></div>
            : <>
              <CompareTable rows={shownTotals} barcodes={barcodes} q={q} onEdit={onEdit} editFile={editFile} />
              <CompareList rows={shownTotals} barcodes={barcodes} q={q} onEdit={onEdit} editFile={editFile} />
            </>}
        </>
        : <div className="p-4 sm:p-6"><M3Empty title="ยังไม่มีไฟล์เทียบยอดสำหรับโกดังนี้ · นำเข้าไฟล์เพื่อดูผลเทียบยอด" icon={<SolarClipboardList size={36} />} /></div>)
        : <>
          <div className="flex flex-col gap-3 px-4 pb-4 pt-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
            <SearchBox value={query} onChange={setQuery} placeholder="ค้นหา ตำแหน่ง / รหัสสินค้า / ผู้ตรวจนับ" />
            <div className="text-sm text-m3-grey-600">
              {q ? <>พบ <b className="font-bold tabular-nums text-m3-grey-800">{shownEntries.length}</b> จาก {entries?.length ?? 0} รายการ</>
                : <><span className="tabular-nums">{entries?.length ?? 0}</span> รายการ · อัปเดตทุก 5 วินาที</>}
            </div>
          </div>
          {entries?.length === 0
            ? <div className="p-4 pt-0 sm:p-6 sm:pt-0"><M3Empty title="ยังไม่มีรายการตรวจนับของวันที่เลือก" /></div>
            : shownEntries.length === 0
              ? <div className="p-4 pt-0 sm:p-6 sm:pt-0"><NoResult q={q} onClear={() => setQuery("")} /></div>
              : <>
                <EntriesTable rows={shownEntries} q={q} onEdit={onEdit} />
                <EntriesList rows={shownEntries} q={q} onEdit={onEdit} />
              </>}
        </>)}
    </section>
  </div>;
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return <div className="relative w-full min-w-0 sm:max-w-sm">
    <input type="text" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
      className={`${m3Cls.input} pr-9`} />
    <SolarMagnifier size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-m3-grey-500" />
  </div>;
}

function NoResult({ q, onClear }: { q: string; onClear: () => void }) {
  return <M3Empty title={q ? `ไม่พบรายการที่ตรงกับ “${q}”` : "ไม่มีรายการในตัวกรองนี้"} icon={<SolarMagnifier size={36} />}>
    <button type="button" className="m3-btn m3-btn-sm m3-btn-outline mt-1" onClick={onClear}>{q ? "ล้างคำค้นหา" : "ล้างตัวกรอง"}</button>
  </M3Empty>;
}

type ComparisonProps = {
  rows: Total[]; barcodes: Map<string, string>; q: string; onEdit?: EntryHandler; editFile?: (product: string) => void;
};

function ReferenceAction({ row, editFile }: { row: Total; editFile: ComparisonProps["editFile"] }) {
  if (!editFile || row.expected === null) return null;
  return <button type="button" className="m3-btn m3-btn-outline m3-btn-sm min-h-9"
    onClick={() => editFile(row.product_id)}>แก้ยอดในไฟล์</button>;
}

function CompareTable({ rows, barcodes, q, onEdit, editFile }: ComparisonProps) {
  return <div className="hidden overflow-x-auto md:block">
    <table aria-label="เทียบยอดกับไฟล์" className="m3-table text-sm">
      <thead><tr><th>รหัสสินค้า</th><th>ชื่อสินค้า</th><th className="m3-num">ในไฟล์</th><th className="m3-num">นับแล้ว</th><th>หน่วย</th><th>ผลเทียบยอด</th>{onEdit && <th>จัดการ</th>}</tr></thead>
      <tbody>{rows.map(row => {
        const kind = countComparisonKind(row.expected, row.counted);
        const barcode = barcodes.get(row.product_id);
        return <tr key={row.product_id}>
          <td className="font-semibold tabular-nums"><Hl text={row.sku} q={q} /></td>
          <td className="!whitespace-normal">
            <div className="line-clamp-1 max-w-[360px]"><Hl text={row.product_name} q={q} /></div>
            {barcode && <div className="text-xs tabular-nums text-m3-grey-500"><Hl text={barcode} q={q} barcode /></div>}
          </td>
          <td className="m3-num tabular-nums">{num(row.expected)} <ReferenceAction row={row} editFile={editFile} /></td>
          <td className={`m3-num font-bold tabular-nums ${kind === "short" ? "text-m3-error-dark" : kind === "over" ? "text-m3-warning-dark" : ""}`}>{num(row.counted)}</td>
          <td className="text-m3-grey-600">{row.base_unit || "—"}</td>
          <td><CompareChip expected={row.expected} counted={row.counted} /></td>
          {onEdit && <td><CountActions entries={row.editableEntries} onEdit={onEdit} /></td>}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function CompareList({ rows, barcodes, q, onEdit, editFile }: ComparisonProps) {
  return <ul className={`md:hidden ${LIST}`}>{rows.map(row => {
    const barcode = barcodes.get(row.product_id);
    return <li key={row.product_id} className="space-y-2 px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="line-clamp-2 text-sm font-bold text-m3-grey-800"><Hl text={row.product_name} q={q} /></div>
          <div className="mt-0.5 break-all text-xs tabular-nums text-m3-grey-500"><Hl text={row.sku} q={q} />{barcode && <> · <Hl text={barcode} q={q} barcode /></>}</div>
        </div>
        <span className="shrink-0"><CompareChip expected={row.expected} counted={row.counted} /></span>
      </div>
      <div className="flex items-baseline gap-4 text-[13px] text-m3-grey-600">
        <span>ในไฟล์ <b className="font-bold tabular-nums text-m3-grey-800">{num(row.expected)}</b></span>
        <span>นับแล้ว <b className="font-bold tabular-nums text-m3-grey-800">{num(row.counted)}</b> {row.base_unit}</span>
      </div>
      <ReferenceAction row={row} editFile={editFile} />
      <CountActions entries={row.editableEntries} onEdit={onEdit} />
    </li>;
  })}</ul>;
}

function EntriesTable({ rows, q, onEdit }: { rows: CountReportEntry[]; q: string; onEdit?: EntryHandler }) {
  return <div className="hidden overflow-x-auto md:block">
    <table aria-label="รายการตรวจนับ" className="m3-table text-sm">
      <thead><tr><th>เวลาบันทึก</th><th>ตำแหน่ง</th><th>รหัสสินค้า</th><th>ชื่อสินค้า</th><th>เลขบาร์โค้ด</th><th className="m3-num">จำนวนที่นับได้</th><th>หน่วย</th><th>ผู้ตรวจนับ</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.request_id}>
        <td className="tabular-nums text-m3-grey-600">{timeLabel(row.counted_at)}</td>
        <td className="font-bold tabular-nums"><Hl text={row.shelf_code} q={q} /></td>
        <td className="tabular-nums"><Hl text={row.sku} q={q} /></td>
        <td className="!whitespace-normal"><div className="line-clamp-1 max-w-[300px]"><Hl text={row.product_name} q={q} /></div></td>
        <td className="tabular-nums text-m3-grey-600"><Hl text={row.barcode ?? ""} q={q} barcode /></td>
        <td className="m3-num font-bold tabular-nums">{row.editable && <CountActions entries={[row]} onEdit={onEdit} />} {num(row.quantity)}</td>
        <td className="text-m3-grey-600">{row.base_unit}</td>
        <td><Hl text={row.counter_name} q={q} /></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function EntriesList({ rows, q, onEdit }: { rows: CountReportEntry[]; q: string; onEdit?: EntryHandler }) {
  return <ul className={`md:hidden ${LIST}`}>{rows.map(row => <li key={row.request_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 py-3.5">
    <div className="min-w-0 flex-1">
      <div className="line-clamp-2 text-sm font-bold text-m3-grey-800"><Hl text={row.product_name} q={q} /></div>
      <div className="mt-0.5 break-all text-xs tabular-nums text-m3-grey-500"><Hl text={row.sku} q={q} />{row.barcode && <> · <Hl text={row.barcode} q={q} barcode /></>}</div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-m3-grey-600">
        <span className="m3-label m3-label-default tabular-nums"><Hl text={row.shelf_code} q={q} /></span>
        <span><Hl text={row.counter_name} q={q} /></span>
        <span className="tabular-nums">{timeLabel(row.counted_at).slice(0, 5)} น.</span>
      </div>
    </div>
    <div className="shrink-0 text-right tabular-nums">
      <span className="font-m3-disp text-xl font-bold text-m3-grey-800">{num(row.quantity)}</span>
      <span className="ml-1 text-xs text-m3-grey-500">{row.base_unit}</span>
    </div>
    {row.editable && <div className="col-span-full"><CountActions entries={[row]} onEdit={onEdit} /></div>}
  </li>)}</ul>;
}


"use client";

import { useEffect, useState } from "react";
import { SolarBuildings } from "@/components/icons";
import { M3Empty, M3ErrorState, M3Field, M3Loading, m3Cls } from "@/components/ui/m3";
import { errorText, getCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import EditCountDialog, { type EditTarget } from "./EditCountDialog";
import EditReferenceDialog, { type ReferenceTarget } from "./EditReferenceDialog";
import AdminCountPanel from "./AdminCountPanel";
import CountScanner from "./CountScanner";
import RoundWorkspace from "./RoundWorkspace";

interface WarehouseOption { warehouse_id: string; warehouse_name: string }
interface Access { warehouses: WarehouseOption[]; userId: string; reviewer: boolean; canManageCounts: boolean; canEdit: boolean }

export default function StockCountWorkspace() {
  const [access, setAccess] = useState<Access>();
  const [warehouse, setWarehouse] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getCount<Access>({}, controller.signal).then(data => {
      setAccess(data);
      const requested = new URLSearchParams(window.location.search).get("warehouse_id");
      const remembered = sessionStorage.getItem(`stock-count-warehouse:${data.userId}`);
      const initial = data.warehouses.find(w => w.warehouse_id === requested)
        ?? data.warehouses.find(w => w.warehouse_id === remembered)
        ?? data.warehouses[0];
      setWarehouse(initial?.warehouse_id ?? "");
      setError("");
    }).catch(e => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [attempt]);
  const [editing, setEditing] = useState<EditTarget>();
  const [referenceTarget, setReferenceTarget] = useState<ReferenceTarget>();
  const onReference = access?.canEdit ? setReferenceTarget : undefined;
  const [version, setVersion] = useState(0);
  const selected = access?.warehouses.find(w => w.warehouse_id === warehouse);
  const warehouseField = access && selected && <M3Field label="โกดังที่ตรวจนับ" className="w-full">
    <select className={`${m3Cls.input} h-12`} value={warehouse} onChange={e => {
      sessionStorage.setItem(`stock-count-warehouse:${access.userId}`, e.target.value);
      setWarehouse(e.target.value);
    }}>
      {access.warehouses.map(w => <option key={w.warehouse_id} value={w.warehouse_id}>{w.warehouse_name}</option>)}
    </select>
  </M3Field>;
  return <div className="w-full min-w-0 space-y-4 pb-4 lg:space-y-5">
    <h1 className="sr-only">ตรวจนับสต็อก</h1>
    {error && <M3ErrorState title={error} retryLabel="ลองใหม่" onRetry={() => setAttempt(n => n + 1)} />}
    {!access && !error && <M3Loading label="กำลังโหลดโกดัง…" />}
    {access && !selected && <div className="m3-card p-4 sm:p-6">
      <M3Empty title="ไม่มีโกดังที่ได้รับสิทธิ์ตรวจนับ" icon={<SolarBuildings size={36} />} />
    </div>}
    {access?.canManageCounts && <AdminCountPanel onReference={onReference} onEdit={access.canEdit ? setEditing : undefined} warehouses={access.warehouses} version={version} onImported={() => setVersion(n => n + 1)} />}
    {access && selected && (access.reviewer
      ? <RoundWorkspace onReference={onReference} key={warehouse} version={version}
          onEdit={access.canEdit ? (entries, action) => setEditing({ warehouse, warehouseName: selected.warehouse_name, entries, action }) : undefined}
          warehouse={warehouse} warehouseName={selected.warehouse_name} selector={warehouseField} />
      : <>
        <div className="w-full lg:w-72">{warehouseField}</div>
        <CountScanner key={warehouse} warehouse={warehouse} />
        <div aria-hidden="true" className="h-[calc(5.25rem+env(safe-area-inset-bottom,0px))] lg:hidden" />
      </>)}
    {referenceTarget && <EditReferenceDialog {...referenceTarget} onCancel={() => setReferenceTarget(undefined)}
      onSaved={() => { setReferenceTarget(undefined); setVersion(n => n + 1); }} />}
    {editing && <EditCountDialog target={editing} onClose={() => {
      setEditing(undefined);
      setVersion(n => n + 1);
    }} />}
  </div>;
}

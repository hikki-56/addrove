"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { Warehouse, Location, Product } from "@/types/models";
import { v4 as uuidv4 } from "uuid";
import { useTabAuth } from "@/context/TabAuthContext";
import {
  fetchAndSyncTransferNotifications,
  saveTransferNotification,
  getPendingTransferNotifications,
  getTransferNotifications,
  markTransferNotificationAcknowledged,
  markTransferCancelled,
  markTransferWaitingApproval,
  markTransferCompleted,
  unmarkTransferCompleted,
  updateTransferTaskProgress,
  type TransferNotification,
} from "@/lib/transfer-notification-utils";
import { subscribeTransferSync } from "@/client/transfer-sync-scheduler";
import { getCountPositions } from "@/lib/stock-count-positions";
import { createTransferStockSnapshot } from "@/client/transfer-stock-snapshot";
import { areBarcodesMatching } from "@/lib/barcode-utils";
import { normalizeWarehouseId, getDefaultLocationsForWarehouse } from "@/lib/warehouse-utils";
import { tagExpressItem } from "@/client/express-tag-utils";
import { useTransferConfirm } from "@/features/transfer/components/TransferConfirmDialog";

export const TransferFormSchema = z.object({
  product_id: z.string(),
  qty: z.number(),
  from_warehouse_id: z.string().min(1, "กรุณาเลือกโกดังต้นทาง"),
  to_warehouse_id: z.string().min(1, "กรุณาเลือกโกดังปลายทาง"),
  moved_by: z.string(),
  document_date: z.string(),
  reference_no: z.string().max(100),
  note: z.string().max(500),
  idempotency_key: z.string(),
});

export type TransferFormInput = z.infer<typeof TransferFormSchema>;

export interface SelectedTransferItem {
  product_id: string;
  product_name: string;
  sku: string;
  barcode?: string;
  stock_qty?: number;
  qty: number;
  location?: string;
}

export function findMatchingProduct(t: Partial<TransferNotification> | null | undefined, products: Product[]): Product | undefined {
  if (!t || !products || products.length === 0) return undefined;

  const targetPid = (t.product_id || "").trim().toLowerCase();
  const targetSku = (t.sku || "").trim().toLowerCase().replace(/^prod-/, "");
  const targetBarcode = (t.barcode || "").trim().toLowerCase();
  const targetName = (t.product_name || "").trim().toLowerCase();
  const targetNote = (t.note || "").trim().toLowerCase();

  // 1. Direct ID / SKU / Barcode match (STRICT)
  const direct = products.find((prod) => {
    const pPid = (prod.product_id || "").trim().toLowerCase();
    const pSku = (prod.sku || "").trim().toLowerCase().replace(/^prod-/, "");
    const pBcode = (prod.barcode || "").trim().toLowerCase();

    if (targetPid && (pPid === targetPid || pSku === targetPid.replace(/^prod-/, ""))) return true;
    if (targetSku && targetSku !== "trf" && !targetSku.startsWith("trf-") && (pSku === targetSku || pPid === `prod-${targetSku}`)) return true;
    if (targetBarcode && targetBarcode !== "trf" && pBcode && pBcode === targetBarcode) return true;
    return false;
  });
  if (direct) return direct;

  // 2. Strict Clean-String Match
  const cleanName = targetName.replace(/[\s\-_#]/g, "");
  const cleanNote = targetNote.replace(/[\s\-_#]/g, "");

  return products.find((prod) => {
    const pName = (prod.product_name || "").replace(/[\s\-_#]/g, "").toLowerCase();
    const pSku = (prod.sku || "").replace(/[\s\-_#]/g, "").toLowerCase();

    if (pName && cleanName && cleanName !== "รายการย้ายสินค้า" && pName === cleanName) return true;
    if (pName && cleanNote && cleanNote === pName) return true;
    if (pSku && pSku.length >= 2 && (cleanName === pSku || cleanNote === pSku)) return true;
    return false;
  });
}

export function areTasksEqual(a: TransferNotification[], b: TransferNotification[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const t1 = a[i];
    const t2 = b[i];
    if (
      t1.id !== t2.id ||
      t1.edit_revision !== t2.edit_revision ||
      t1.status !== t2.status ||
      t1.current_step !== t2.current_step ||
      t1.current_step_text !== t2.current_step_text ||
      t1.qty !== t2.qty ||
      t1.product_id !== t2.product_id ||
      t1.sku !== t2.sku ||
      t1.barcode !== t2.barcode ||
      t1.from_warehouse_id !== t2.from_warehouse_id ||
      t1.to_warehouse_id !== t2.to_warehouse_id ||
      t1.from_location_id !== t2.from_location_id ||
      t1.to_location_id !== t2.to_location_id
    ) {
      return false;
    }
  }
  return true;
}

export const defaultStaff = [
  { id: "usr-staff-01", full_name: "สมชาย ใจดี", role: "WAREHOUSE_STAFF" },
  { id: "usr-staff-02", full_name: "สมศักดิ์ ขยันยิ่ง", role: "WAREHOUSE_STAFF" },
  { id: "usr-staff-03", full_name: "วิภาดา แสงทอง", role: "WAREHOUSE_STAFF" },
  { id: "usr-staff-04", full_name: "ณรงค์เดช ชัยชนะ", role: "WAREHOUSE_STAFF" },
  { id: "usr-staff-05", full_name: "กนกวรรณ รัตนรัตน์", role: "WAREHOUSE_STAFF" },
  { id: "usr-staff-06", full_name: "ธนพล วงษ์สว่าง", role: "WAREHOUSE_STAFF" },
];

/** รูปแบบแถวดิบจาก /api/users ก่อน normalize */
interface RawUserRecord {
  user_id?: string;
  id?: string;
  full_name?: string;
  name?: string;
  role?: string;
  active?: boolean;
}

/** เอกสารใบเบิกที่ server สร้างแล้วตอบกลับ (subset ที่ flow นี้ใช้) */
interface CreatedTransferDoc {
  document_id: string;
  document_no?: string;
  created_at?: string;
}

export interface UseTransferMovementOptions {
  activeWhId: string;
  warehouses: Warehouse[];
  products: Product[];
  refreshData: () => void;
  productsLoading?: boolean;
}

export function useTransferMovement({
  activeWhId,
  warehouses,
  products,
  refreshData,
  productsLoading = false,
}: UseTransferMovementOptions) {
  const { user: tabUser } = useTabAuth();
  const [activeMode, setActiveMode] = useState<"ADMIN_CREATE" | "STAFF_EXECUTE" | "WAITING_APPROVAL">(
    () => (tabUser?.role === "APPROVER" ? "WAITING_APPROVAL" : "ADMIN_CREATE")
  );

  useEffect(() => {
    if (tabUser?.role === "APPROVER") {
      setActiveMode("WAITING_APPROVAL");
    }
  }, [tabUser?.role]);
  const [submitted, setSubmitted] = useState(false);
  const [assignedStaff, setAssignedStaff] = useState("");
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [pendingTasks, setPendingTasks] = useState<TransferNotification[]>([]);
  const [waitingApprovalTasks, setWaitingApprovalTasks] = useState<TransferNotification[]>([]);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [isCleaningUp, setIsCleaningUp] = useState(false);
  const [selectedTask, setSelectedTask] = useState<TransferNotification | null>(null);
  const [staffStep, setStaffStep] = useState<number>(1);
  const [staffScanProductInput, setStaffScanProductInput] = useState("");
  const [staffScanSourceLocationInput, setStaffScanSourceLocationInput] = useState("");
  const [staffScanDestLocationInput, setStaffScanDestLocationInput] = useState("");
  const [sourceLocations, setSourceLocations] = useState<Location[]>([]);
  const [destLocations, setDestLocations] = useState<Location[]>([]);
  const [scannedFromLocation, setScannedFromLocation] = useState("");
  const [scannedToLocation, setScannedToLocation] = useState("");
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState(false);
  const [sourceAllocations, setSourceAllocations] = useState<Array<{ location_id: string; location_name?: string; max_qty?: number; qty: number }>>([]);
  const [staffError, setStaffError] = useState("");
  const [staffSuccess, setStaffSuccess] = useState("");
  // แถบ error ของบ้านสำหรับผลลัพธ์ action ที่ล้มเหลว (อนุมัติ/ปฏิเสธ/ยกเลิก) — แทน alert() ของเบราว์เซอร์
  const [actionError, setActionError] = useState("");
  const clearActionError = useCallback(() => setActionError(""), []);
  const { confirmTransfer, dialogElement: confirmDialogElement } = useTransferConfirm();

  const staffProductInputRef = useRef<HTMLInputElement | null>(null);
  const staffSourceLocationInputRef = useRef<HTMLInputElement | null>(null);
  const staffDestLocationInputRef = useRef<HTMLInputElement | null>(null);
  const isStepTransitioningRef = useRef<boolean>(false);
  const sourceStockSnapshotRef = useRef<ReturnType<typeof createTransferStockSnapshot> | null>(null);
  if (!sourceStockSnapshotRef.current) sourceStockSnapshotRef.current = createTransferStockSnapshot();
  useEffect(() => { sourceStockSnapshotRef.current?.clear(); }, [selectedTask?.id, tabUser?.id]);
  // เก็บ idempotency base key ของ "ชุดข้อมูลที่กำลังส่ง" — ต้องคงเดิมระหว่าง retry
  // เพื่อไม่ให้เกิดใบเบิกซ้ำ (regenerate เฉพาะเมื่อ submit สำเร็จ หรือผู้ใช้ resetForm)
  const idempotencyBaseKeyRef = useRef<string>(uuidv4());

  const form = useForm<TransferFormInput>({
    resolver: zodResolver(TransferFormSchema),
    defaultValues: {
      from_warehouse_id: activeWhId,
      to_warehouse_id: activeWhId === "wh-1" || activeWhId === "wh-01" ? "wh-2" : "wh-1",
      product_id: "",
      qty: 1,
      moved_by: "",
      document_date: new Date().toISOString().slice(0, 10),
      reference_no: "",
      note: "",
      idempotency_key: uuidv4(),
    },
  });

  const { register, handleSubmit, watch, setValue, reset, formState: { errors, isSubmitting } } = form;

  const watchProduct = watch("product_id");
  const watchFromWh = watch("from_warehouse_id");
  const watchToWh = watch("to_warehouse_id");
  const watchQty = watch("qty");
  const watchMovedBy = watch("moved_by");

  const [staffList, setStaffList] = useState<Array<{ id: string; full_name: string; role: string }>>(defaultStaff);

  // รายชื่อผู้รับมอบหมายใช้เฉพาะฟอร์มสร้างใบเบิกของแอดมิน
  useEffect(() => {
    if (tabUser?.role !== "ADMIN") return;
    let isMounted = true;
    fetch("/api/users")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!isMounted || !json || !json.data || !Array.isArray(json.data)) return;
        const fetched: Array<{ id: string; full_name: string; role: string }> = json.data
          .filter((u: RawUserRecord) => u && u.active !== false)
          .map((u: RawUserRecord) => ({
            id: String(u.user_id || u.id || "").trim(),
            full_name: String(u.full_name || u.name || "").trim(),
            role: String(u.role || "WAREHOUSE_STAFF").trim(),
          }))
          .filter((u: { id: string; full_name: string }) => u.id && u.full_name);

        if (fetched.length > 0) {
          setStaffList(fetched);
        }
      })
      .catch(() => { });

    return () => {
      isMounted = false;
    };
  }, [tabUser?.role]);

  // Initialize from_warehouse_id and to_warehouse_id on initial mount or when active warehouse prop changes
  const isInitializedRef = useRef(false);
  const prevActiveWhPropRef = useRef(activeWhId);

  useEffect(() => {
    if (activeWhId && (!isInitializedRef.current || prevActiveWhPropRef.current !== activeWhId)) {
      isInitializedRef.current = true;
      prevActiveWhPropRef.current = activeWhId;
      setValue("from_warehouse_id", activeWhId);
      const otherWh = warehouses.find((w) => w.warehouse_id !== activeWhId)?.warehouse_id || (activeWhId === "wh-1" || activeWhId === "wh-01" ? "wh-2" : "wh-1");
      setValue("to_warehouse_id", otherWh);
    }
  }, [activeWhId, setValue, warehouses]);

  // When source warehouse changes, ensure destination warehouse is not the same
  useEffect(() => {
    if (watchFromWh && watchToWh === watchFromWh) {
      const otherWh = warehouses.find((w) => w.warehouse_id !== watchFromWh)?.warehouse_id || (watchFromWh === "wh-1" || watchFromWh === "wh-01" ? "wh-2" : "wh-1");
      setValue("to_warehouse_id", otherWh);
    }
  }, [watchFromWh, watchToWh, warehouses, setValue]);

  const [fromWhProducts, setFromWhProducts] = useState<Product[]>([]);

  // Fetch products belonging strictly to the selected source warehouse (watchFromWh)
  useEffect(() => {
    let isMounted = true;
    const targetWh = watchFromWh || activeWhId;
    if (!targetWh) return;
    const useLoadedProducts = normalizeWarehouseId(targetWh) === normalizeWarehouseId(activeWhId);
    if (useLoadedProducts && productsLoading) return;
    const controller = new AbortController();

    const source = useLoadedProducts
      ? Promise.resolve({ data: products })
      : fetch(`/api/products?warehouse_id=${encodeURIComponent(targetWh)}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        }).then((res) => {
          if (!res.ok) throw new Error("โหลดสินค้าต้นทางไม่สำเร็จ กรุณาลองใหม่");
          return res.json();
        });
    source
      .then((json) => {
        if (!isMounted) return;
        const list: Product[] = Array.isArray(json.data) ? json.data : json.data?.items || [];

        // Aggregate quantities across different locations for the same SKU
        const map = new Map<string, Product>();
        for (const p of list) {
          const normSku = (p.sku || "").trim().toLowerCase().replace(/^prod-/, "");
          const normId = (p.product_id || "").trim().toLowerCase().replace(/^prod-/, "");
          const key = normSku || normId;
          if (!key) continue;

          const qty = p.quantity ?? p.total_quantity ?? 0;
          const existing = map.get(key);

          if (!existing) {
            map.set(key, { ...p, quantity: qty, total_quantity: qty });
          } else {
            const existingQty = existing.quantity ?? existing.total_quantity ?? 0;
            const newQty = existingQty + qty;
            let combinedLoc = existing.location || "";
            if (p.location && p.location !== existing.location) {
              if (!combinedLoc) {
                combinedLoc = p.location;
              } else if (!combinedLoc.split(", ").includes(p.location)) {
                combinedLoc = `${combinedLoc}, ${p.location}`;
              }
            }
            map.set(key, { ...existing, quantity: newQty, total_quantity: newQty, location: combinedLoc });
          }
        }

        setFromWhProducts(Array.from(map.values()));
      })
      .catch((err) => {
        if (isMounted && !controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "โหลดสินค้าต้นทางไม่สำเร็จ");
        }
      });

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [watchFromWh, activeWhId, products, productsLoading]);

  const [selectedItems, setSelectedItems] = useState<SelectedTransferItem[]>([]);

  const addTransferItem = useCallback((prod: Product) => {
    setSuccessMessage("");
    const stockQty = prod.quantity ?? prod.total_quantity ?? 0;
    setSelectedItems((prev) => {
      const idx = prev.findIndex((i) => i.product_id === prod.product_id);
      if (idx >= 0) {
        const copy = [...prev];
        const maxQty = copy[idx].stock_qty ?? stockQty;
        const nextQty = Math.min(copy[idx].qty + 1, maxQty);
        copy[idx] = { ...copy[idx], qty: Math.max(1, nextQty) };
        return copy;
      }
      return [
        ...prev,
        {
          product_id: prod.product_id,
          product_name: prod.product_name,
          sku: prod.sku,
          barcode: prod.barcode,
          qty: stockQty > 0 ? 1 : 1,
          stock_qty: stockQty,
          location: prod.location || "",
        },
      ];
    });
  }, []);

  const updateItemQty = useCallback((index: number, newQty: number) => {
    setSelectedItems((prev) => {
      const copy = [...prev];
      if (copy[index]) {
        const stockQty = copy[index].stock_qty;
        let qty = Math.max(0, newQty);
        if (stockQty !== undefined && stockQty !== null && stockQty > 0) {
          qty = Math.min(qty, stockQty);
        }
        copy[index] = { ...copy[index], qty };
      }
      return copy;
    });
  }, []);

  const removeItem = useCallback((index: number) => {
    setSelectedItems((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const clearItems = useCallback(() => {
    setSelectedItems([]);
  }, []);

  // When source warehouse changes, reset selectedItems
  const prevFromWhRef = useRef(watchFromWh);
  useEffect(() => {
    if (prevFromWhRef.current && prevFromWhRef.current !== watchFromWh) {
      setValue("product_id", "");
      setSelectedItems([]);
    }
    prevFromWhRef.current = watchFromWh;
  }, [watchFromWh, setValue]);

  // Derived selected product from source warehouse items
  const activeProductList = fromWhProducts.length > 0 ? fromWhProducts : (products || []);
  const cleanSearchVal = (watchProduct || "").trim().toLowerCase();
  const selectedProduct = cleanSearchVal
    ? activeProductList.find(
      (p) =>
        p.product_id.toLowerCase() === cleanSearchVal ||
        p.sku.toLowerCase() === cleanSearchVal ||
        (p.barcode && p.barcode.trim().toLowerCase() === cleanSearchVal) ||
        p.product_id.toLowerCase() === `prod-${cleanSearchVal}`
    ) ||
    activeProductList.find(
      (p) =>
        (p.barcode && p.barcode.trim().toLowerCase().includes(cleanSearchVal)) ||
        (p.sku && p.sku.trim().toLowerCase().includes(cleanSearchVal)) ||
        (p.product_name && p.product_name.trim().toLowerCase().includes(cleanSearchVal))
    ) ||
    null
    : null;

  // Notification sync
  useEffect(() => {
    const updateTasks = () => {
      const all = getTransferNotifications();
      const isAdmin = tabUser?.role === "ADMIN" || tabUser?.role === "APPROVER";
      const isStaff = !isAdmin;

      // If staff, strictly filter by the active warehouse they scanned into
      const pending = isStaff
        ? getPendingTransferNotifications(tabUser?.name, activeWhId)
        : getPendingTransferNotifications(undefined, undefined);

      const waiting = all.filter((t) => t && t.status === "WAITING_APPROVAL");

      // An open scanner must use the same product, route and quantity as the server.
      if (selectedTask) {
        const latest = all.find(t => t.id === selectedTask.id);
        if (latest && (latest.edit_revision ?? 0) > (selectedTask.edit_revision ?? 0)) {
          setSelectedTask(null);
          setStaffStep(1);
          setActionError(`ใบเบิก ${latest.doc_no || latest.sku} มีการแก้ไข โปรดตรวจของที่หยิบไว้และเปิดใบล่าสุดเพื่อสแกนใหม่`);
        }
      }
      setPendingTasks((prev) => (areTasksEqual(prev, pending) ? prev : pending));
      setWaitingApprovalTasks((prev) => (areTasksEqual(prev, waiting) ? prev : waiting));
    };
    updateTasks();

    const unsubscribeSync = subscribeTransferSync(updateTasks);

    window.addEventListener("stockify-transfer-created", updateTasks);
    window.addEventListener("stockify-transfer-updated", updateTasks);
    window.addEventListener("stockify-warehouse-changed", updateTasks);
    window.addEventListener("storage", updateTasks);
    return () => {
      unsubscribeSync();
      window.removeEventListener("stockify-transfer-created", updateTasks);
      window.removeEventListener("stockify-transfer-updated", updateTasks);
      window.removeEventListener("stockify-warehouse-changed", updateTasks);
      window.removeEventListener("storage", updateTasks);
    };
  }, [tabUser, activeWhId, selectedTask]);

  useEffect(() => {
    // รีเซ็ตสถานะการสแกนทั้งหมดทุกครั้งที่เปิดใบงานใหม่/ปิด modal
    // กันค่าที่สแกนไว้ของรายการก่อนหน้า (เช่น ตำแหน่งปลายทาง) ค้างไปรายการถัดไป
    setStaffScanProductInput("");
    setStaffScanSourceLocationInput("");
    setStaffScanDestLocationInput("");
    setScannedFromLocation("");
    setScannedToLocation("");
    setSourceAllocations([]);
    setStaffError("");
    setStaffSuccess("");
    isStepTransitioningRef.current = false;
    if (selectedTask?.to_warehouse_id) {
      const destWhId = normalizeWarehouseId(selectedTask.to_warehouse_id);
      fetch(`/api/locations?warehouse_id=${destWhId}`)
        .then((r) => r.json())
        .then((d) => {
          if (d.success && Array.isArray(d.data) && d.data.length > 0) {
            setDestLocations(d.data.filter((l: Location) => l && l.active !== false));
          } else {
            setDestLocations(getDefaultLocationsForWarehouse(destWhId));
          }
        })
        .catch(() => {
          setDestLocations(getDefaultLocationsForWarehouse(destWhId));
        });
    }
  }, [selectedTask]);

  const handleCleanupHistory = async () => {
    if (typeof window === "undefined") return;
    // สเปก 6.4: เคลียร์เฉพาะรายการที่ทำเสร็จแล้ว (COMPLETED) — PENDING/WAITING_APPROVAL ต้องอยู่ครบ
    // และจำนวนใน dialog ต้องตรงกับจำนวนที่จะถูกลบจริง
    const allTasks = getTransferNotifications();
    const completedTasks = allTasks.filter((t) => t.status === "COMPLETED");
    const removedKeys = new Set<string>();
    completedTasks.forEach((t) => {
      if (t.id) removedKeys.add(t.id.trim().toLowerCase());
      if (t.doc_no) removedKeys.add(t.doc_no.trim().toLowerCase());
    });

    // ยืนยันด้วยค่าจริงผ่าน modal ของบ้าน (สเปก 6.4)
    const confirmed = await confirmTransfer({ action: "cleanup", count: completedTasks.length });
    if (!confirmed) return;
    setActionError("");
    setIsCleaningUp(true);
    try {
      const remainingTasks = allTasks.filter((t) => !completedTasks.includes(t));
      localStorage.setItem("stockify_transfer_notifications", JSON.stringify(remainingTasks));

      // เคลียร์ id/doc_no ของรายการที่ลบออกจาก completed list ด้วย กันค้างในเครื่องอื่น
      const rawCompleted = localStorage.getItem("stockify_completed_transfers");
      if (rawCompleted) {
        const completedList: unknown = JSON.parse(rawCompleted);
        if (Array.isArray(completedList)) {
          const keptCompleted = completedList.filter(
            (item) => !removedKeys.has(String(item || "").trim().toLowerCase())
          );
          localStorage.setItem("stockify_completed_transfers", JSON.stringify(keptCompleted));
        }
      }

      setPendingTasks((prev) => prev.filter((t) => t.status === "PENDING"));
      setWaitingApprovalTasks((prev) => prev.filter((t) => t.status === "WAITING_APPROVAL"));
      window.dispatchEvent(new Event("stockify-transfer-updated"));
    } catch (e) {
      console.error("[CleanupHistory] Client cleanup error:", e);
    } finally {
      setIsCleaningUp(false);
    }
  };

  const handleCancelTransfer = async (
    eOrTask: React.MouseEvent | TransferNotification,
    taskParam?: TransferNotification
  ) => {
    if ("stopPropagation" in eOrTask && typeof eOrTask.stopPropagation === "function") {
      eOrTask.stopPropagation();
    }
    const t = taskParam || (eOrTask as TransferNotification);
    if (!t || !t.id) return;

    // ยืนยันด้วยค่าจริงผ่าน modal ของบ้าน (สเปก 6.4) แทน window.confirm
    const confirmed = await confirmTransfer({
      action: "cancel",
      docNo: t.doc_no,
      productName: t.product_name,
      qty: t.qty,
      route: `${t.from_warehouse_name} → ${t.to_warehouse_name}`,
    });
    if (!confirmed) return;
    setActionError("");

    // --- OPTIMISTIC UI: Instant response in 0.05s ---
    setCancellingId(t.id);
    markTransferCancelled(t.id);
    setPendingTasks((prev) => prev.filter((task) => task.id !== t.id));
    setWaitingApprovalTasks((prev) => prev.filter((task) => task.id !== t.id));
    window.dispatchEvent(new Event("stockify-transfer-updated"));

    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const storedToken =
        typeof window !== "undefined"
          ? sessionStorage.getItem("stockify_tab_token") ||
          localStorage.getItem("stockify_tab_token") ||
          (function () {
            try {
              return JSON.parse(sessionStorage.getItem("stockify_tab_session") || "{}")?.token;
            } catch {
              return null;
            }
          })()
          : null;
      if (storedToken) {
        headers["x-tab-token"] = storedToken;
        headers["Authorization"] = `Bearer ${storedToken}`;
      }

      const res = await fetch(`/api/movements/transfer/${t.id}/cancel`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ note: "ยกเลิกโดย Admin" }),
      });
      const json = await res.json();
      if (!json.success) {
        // Rollback optimistic state (รวมถึงลบ id ออกจาก completed list ที่ markTransferCancelled เพิ่มไว้)
        unmarkTransferCompleted(t.id);
        setPendingTasks((prev) => [t, ...prev.filter((item) => item.id !== t.id)]);
        window.dispatchEvent(new Event("stockify-transfer-updated"));
        setActionError(`ยกเลิกไม่สำเร็จ: ${json.message || "เกิดข้อผิดพลาด"}`);
      }
    } catch {
      unmarkTransferCompleted(t.id);
      setPendingTasks((prev) => [t, ...prev.filter((item) => item.id !== t.id)]);
      window.dispatchEvent(new Event("stockify-transfer-updated"));
      setActionError("ยกเลิกไม่สำเร็จ: เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์");
    } finally {
      setCancellingId(null);
    }
  };

  const handleApproveTransfer = async (t: TransferNotification) => {
    // ยืนยันด้วยค่าจริงผ่าน modal ของบ้าน (สเปก 6.4) แทน window.confirm
    const confirmed = await confirmTransfer({
      action: "approve",
      docNo: t.doc_no,
      productName: t.product_name,
      qty: t.qty,
      route: `${t.from_warehouse_name} → ${t.to_warehouse_name}`,
    });
    if (!confirmed) return;
    setActionError("");

    // --- OPTIMISTIC UI: Instant response in 0.05s ---
    setApprovingId(t.id);
    markTransferCompleted(t.id);
    setWaitingApprovalTasks((prev) => prev.filter((item) => item.id !== t.id));
    setPendingTasks((prev) => prev.filter((item) => item.id !== t.id));

    try {
      tagExpressItem({
        id: `iss_trf-mov-${t.id}_${t.sku}_0`,
        type: "ISSUE",
        tag: "เบิกสินค้าเข้า Express",
        status: "PENDING",
        sku: t.sku,
        barcode: t.barcode || t.sku || "",
        product_name: t.product_name || t.sku || "สินค้า",
        quantity: t.qty,
        location: t.from_location_id || "-",
        warehouse: t.from_warehouse_name || "โกดัง",
        warehouse_code: t.from_warehouse_id || "01",
        document_no: t.doc_no || "TRF",
        document_date: new Date().toISOString().slice(0, 10),
      });

      tagExpressItem({
        id: `trf_doc_${t.id}_${t.sku}_0`,
        type: "TRANSFER",
        tag: "ย้ายสินค้าเข้า Express",
        status: "PENDING",
        sku: t.sku,
        barcode: t.barcode || t.sku || "",
        product_name: t.product_name || t.sku || "สินค้า",
        quantity: t.qty,
        location: t.to_location_id || t.from_location_id || "-",
        warehouse: t.from_warehouse_name || "โกดัง",
        warehouse_code: t.from_warehouse_id || "01",
        document_no: t.doc_no || "TRF",
        document_date: new Date().toISOString().slice(0, 10),
      });
    } catch { }

    window.dispatchEvent(new Event("stockify-transfer-updated"));
    window.dispatchEvent(new Event("stockify-express-tags-updated"));

    // Background server sync
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const storedToken =
        typeof window !== "undefined"
          ? sessionStorage.getItem("stockify_tab_token") ||
          localStorage.getItem("stockify_tab_token") ||
          (function () {
            try {
              return JSON.parse(sessionStorage.getItem("stockify_tab_session") || "{}")?.token;
            } catch {
              return null;
            }
          })()
          : null;

      if (storedToken) {
        headers["x-tab-token"] = storedToken;
        headers["Authorization"] = `Bearer ${storedToken}`;
      }

      const res = await fetch(`/api/movements/transfer/${t.id}/approve`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          from_location_id: t.from_location_id,
          to_location_id: t.to_location_id,
          source_allocations: t.source_allocations,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        // Rollback optimistic state if server failed (รวมถึงลบ id ออกจาก completed list
        // ไม่งั้น sync ถัดไปจะ force รายการเป็น COMPLETED และหายจากคิวถาวร)
        console.error("[Optimistic Transfer Approval] Server error:", json.message);
        unmarkTransferCompleted(t.id);
        setWaitingApprovalTasks((prev) => [t, ...prev.filter((item) => item.id !== t.id)]);
        window.dispatchEvent(new Event("stockify-transfer-updated"));
        setActionError(`อนุมัติไม่สำเร็จ: ${json.message || "เกิดข้อผิดพลาดจากเซิร์ฟเวอร์"}`);
      } else {
        refreshData();
      }
    } catch (err: unknown) {
      console.error("[Optimistic Transfer Approval] Network error:", err);
      unmarkTransferCompleted(t.id);
      setWaitingApprovalTasks((prev) => [t, ...prev.filter((item) => item.id !== t.id)]);
      window.dispatchEvent(new Event("stockify-transfer-updated"));
      setActionError("อนุมัติไม่สำเร็จ: เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์");
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectTransfer = async (e: React.MouseEvent, t: TransferNotification) => {
    e.stopPropagation();

    // ยืนยันด้วยค่าจริงผ่าน modal ของบ้าน (สเปก 6.4) แทน window.confirm
    const confirmed = await confirmTransfer({
      action: "reject",
      docNo: t.doc_no,
      productName: t.product_name,
      qty: t.qty,
      route: `${t.from_warehouse_name} → ${t.to_warehouse_name}`,
    });
    if (!confirmed) return;
    setActionError("");

    // --- OPTIMISTIC UI ---
    setCancellingId(t.id);
    markTransferCancelled(t.id);
    setWaitingApprovalTasks((prev) => prev.filter((task) => task.id !== t.id));
    window.dispatchEvent(new Event("stockify-transfer-updated"));

    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const storedToken =
        typeof window !== "undefined"
          ? sessionStorage.getItem("stockify_tab_token") ||
          localStorage.getItem("stockify_tab_token")
          : null;

      if (storedToken) {
        headers["x-tab-token"] = storedToken;
        headers["Authorization"] = `Bearer ${storedToken}`;
      }

      const res = await fetch(`/api/movements/transfer/${t.id}/reject`, {
        method: "POST",
        headers,
        body: JSON.stringify({ note: "ปฏิเสธโดย Admin" }),
      });
      const json = await res.json();
      if (!json.success) {
        unmarkTransferCompleted(t.id);
        setWaitingApprovalTasks((prev) => [t, ...prev.filter((item) => item.id !== t.id)]);
        window.dispatchEvent(new Event("stockify-transfer-updated"));
        setActionError(`ปฏิเสธไม่สำเร็จ: ${json.message || "เกิดข้อผิดพลาด"}`);
      }
    } catch {
      unmarkTransferCompleted(t.id);
      setWaitingApprovalTasks((prev) => [t, ...prev.filter((item) => item.id !== t.id)]);
      window.dispatchEvent(new Event("stockify-transfer-updated"));
      setActionError("ปฏิเสธไม่สำเร็จ: เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์");
    } finally {
      setCancellingId(null);
    }
  };

  const handleVerifyProductBarcode = (scannedCode: string) => {
    if (!selectedTask || isStepTransitioningRef.current) return;
    setStaffError("");
    setStaffSuccess("");

    const norm = (val?: string) => (val || "").trim().toLowerCase().replace(/[\s\-_#]/g, "");

    const scannedNorm = norm(scannedCode);
    if (!scannedNorm) {
      setStaffError("กรุณาสแกนหรือระบุบาร์โค้ดสินค้า");
      return;
    }

    const matchedProduct = findMatchingProduct(selectedTask, products);

    // Candidates extracted strictly in order: 1. Barcode, 2. SKU, 3. Product ID
    const targetBarcode = selectedTask.barcode || matchedProduct?.barcode || "";
    const targetSku = selectedTask.sku || matchedProduct?.sku || "";
    const targetPid = selectedTask.product_id || matchedProduct?.product_id || "";

    const normBarcode = norm(targetBarcode);
    const normSku = norm(targetSku);
    const normPid = norm(targetPid).replace(/^prod/, "");

    // Exclude TRF document numbers or placeholders
    if (selectedTask.doc_no && norm(selectedTask.doc_no) === scannedNorm) {
      setStaffError(
        `รหัสที่สแกนเป็นเลขที่ใบงาน (${scannedCode}) ไม่ใช่บาร์โค้ดสินค้า! กรุณาสแกนป้ายบาร์โค้ดบนตัวสินค้า`
      );
      return;
    }

    const is4Digit = /^\d{4}$/.test(scannedNorm);
    const digitsBarcode = targetBarcode.replace(/\D/g, "");
    const digitsSku = targetSku.replace(/\D/g, "");

    const isBarcode4Match = Boolean(
      is4Digit && (
        (normBarcode && (normBarcode.endsWith(scannedNorm) || digitsBarcode.endsWith(scannedNorm))) ||
        (!normBarcode && normSku && (normSku.endsWith(scannedNorm) || digitsSku.endsWith(scannedNorm)))
      )
    );

    const isBarcodeMatch = Boolean(normBarcode && scannedNorm === normBarcode);
    const isSkuMatch = Boolean(normSku && scannedNorm === normSku);
    const isPidMatch = Boolean(normPid && (scannedNorm === normPid || scannedNorm === `prod${normPid}`));

    const isMatch = isBarcodeMatch || isSkuMatch || isPidMatch || isBarcode4Match;

    // Check if task is missing barcode & product info completely
    if (!targetBarcode && !targetSku && !targetPid) {
      setStaffError("ใบงานนี้ไม่มีข้อมูลบาร์โค้ดสินค้า กรุณาให้ผู้ดูแลสร้างใบงานใหม่หรือแก้ไขข้อมูลสินค้า");
      return;
    }

    if (isMatch) {
      // ขั้นตอนที่ 2 (สแกนต้นทาง) ถูกคอมเมนต์ไว้ชั่วคราว -> ข้ามไปขั้นตอนปลายทางทันที
      setStaffSuccess(getCountPositions(selectedTask.from_warehouse_id)
        ? "บาร์โค้ดสินค้าถูกต้อง เลือกห้องและชั้นที่หยิบสินค้า"
        : `บาร์โค้ดสินค้าถูกต้อง เลือกตำแหน่งปลายทางใน ${selectedTask.to_warehouse_name}`);
      setStaffScanProductInput("");
      setStaffScanDestLocationInput("");

      isStepTransitioningRef.current = true;
      setTimeout(() => {
        isStepTransitioningRef.current = false;
      }, 500);

      const destWhId = normalizeWarehouseId(selectedTask.to_warehouse_id || "");
      fetch(`/api/locations?warehouse_id=${destWhId}`)
        .then((r) => r.json())
        .then((d) => {
          if (d.success && Array.isArray(d.data) && d.data.length > 0) {
            setDestLocations(d.data.filter((l: Location) => l && l.active !== false));
          } else {
            setDestLocations(getDefaultLocationsForWarehouse(destWhId));
          }
        })
        .catch(() => {
          setDestLocations(getDefaultLocationsForWarehouse(destWhId));
        });

      setStaffStep(3);
      updateTransferTaskProgress(selectedTask.id, 3, "กำลังนำเข้าตำแหน่งปลายทาง", selectedTask.edit_revision);
    } else {
      const displayExpected = [targetBarcode, targetSku]
        .filter(Boolean)
        .filter((v, i, a) => a.indexOf(v) === i)
        .join(" / ");

      setStaffError(
        `บาร์โค้ดไม่ตรงกับสินค้าที่ต้องย้าย! (ที่สแกน: "${scannedCode}" / ต้องการ: "${displayExpected || selectedTask.product_name}")`
      );
    }
  };

  const handleVerifySourceLocationBarcode = async (scannedCode: string, requestedQty?: number) => {
    if (!selectedTask || isStepTransitioningRef.current) return;
    setStaffError("");
    setStaffSuccess("");

    const norm = (val?: string) => (val || "").trim().toLowerCase().replace(/[\s\-_#]/g, "");

    const code = scannedCode.trim().toLowerCase();
    if (!code) {
      setStaffError(
        `กรุณาสแกนหรือระบุรหัสตำแหน่งต้นทางใน "${selectedTask.from_warehouse_name}"`
      );
      return;
    }

    const srcWhId = normalizeWarehouseId(selectedTask.from_warehouse_id || "");
    let validLocs = (sourceLocations || []).filter(
      (l) => l && l.warehouse_id && normalizeWarehouseId(l.warehouse_id) === srcWhId
    );
    if (validLocs.length === 0) {
      validLocs = getDefaultLocationsForWarehouse(srcWhId);
    }

    const cleanCode = code.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");

    const matchedLoc = validLocs.find((loc) => {
      const locId = (loc.location_id || "").trim().toLowerCase();
      const locCode = (loc.location_code || "").trim().toLowerCase();
      const locName = (loc.location_name || "").trim().toLowerCase();
      const shelfCode = ((loc as unknown as { shelf_code?: string }).shelf_code || "").trim().toLowerCase();

      const cleanLocId = locId.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");
      const cleanLocCode = locCode.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");
      const cleanShelfCode = shelfCode.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");
      const cleanLocName = locName.replace(/[\s\-_#]/g, "");

      return (
        code === locId ||
        code === locCode ||
        code === locName ||
        code === shelfCode ||
        (cleanLocCode && cleanCode === cleanLocCode) ||
        (cleanShelfCode && cleanCode === cleanShelfCode) ||
        (cleanLocId && cleanCode === cleanLocId) ||
        (cleanLocName && cleanCode === cleanLocName)
      );
    });

    if (!matchedLoc) {
      const sampleNames = validLocs
        .map((l) => l.location_code || l.location_name)
        .filter(Boolean)
        .slice(0, 4)
        .join(", ");

      setStaffError(
        `ไม่พบตำแหน่ง/ชั้นวาง "${scannedCode}" ใน "${selectedTask.from_warehouse_name}" กรุณาสแกนชั้นวางที่มีอยู่จริงในโกดังนี้${sampleNames ? ` (เช่น ${sampleNames})` : ""}`
      );
      return;
    }

    const targetLocId = (
      matchedLoc.location_code ||
      matchedLoc.location_name ||
      matchedLoc.location_id
    ).toUpperCase();
    const targetLocName = matchedLoc.location_name || matchedLoc.location_code || targetLocId;

    // Check picked total so far (excluding if re-picking same location)
    const existingPicks = sourceAllocations.filter((a) => a.location_id !== targetLocId);
    const currentPickedTotal = existingPicks.reduce((sum, a) => sum + a.qty, 0);
    const remainingNeeded = Math.max(0, selectedTask.qty - currentPickedTotal);

    if (remainingNeeded <= 0) {
      setStaffError(`สแกนหยิบสินค้าครบจำนวนตามใบงานแล้ว (${selectedTask.qty.toLocaleString()} ชิ้น)`);
      return;
    }

    let availableLocStock = remainingNeeded;

    try {
      const items = await sourceStockSnapshotRef.current!.get(srcWhId);
      const normTargetSku = norm(selectedTask.sku || selectedTask.product_id);
      const matchedProductRows = items.filter((p: any) => {
        const pSku = norm(p.sku || p.product_id);
        return pSku === normTargetSku;
      });

      const targetNormLoc = norm(targetLocId);
      const locItem = matchedProductRows.find((p: any) => {
        const pLoc = norm(p.location || p.location_id || "");
        return pLoc === targetNormLoc || pLoc.includes(targetNormLoc) || targetNormLoc.includes(pLoc);
      });

      if (locItem && typeof locItem.quantity === "number") {
        availableLocStock = locItem.quantity;
      } else if (matchedProductRows.length === 1 && typeof matchedProductRows[0].quantity === "number") {
        availableLocStock = matchedProductRows[0].quantity;
      }
    } catch (error) {
      setStaffError(error instanceof Error ? error.message : "โหลดสต็อกต้นทางไม่สำเร็จ กรุณาลองอีกครั้ง");
      return;
    }

    if (availableLocStock <= 0) {
      setStaffError(`ตำแหน่ง "${targetLocId}" ไม่มีสินค้าคงเหลือในคลัง`);
      return;
    }

    // Determine how much to take from this location
    let takeQty = Math.min(availableLocStock, remainingNeeded);
    if (requestedQty && requestedQty > 0) {
      takeQty = Math.min(requestedQty, availableLocStock, remainingNeeded);
    }

    if (takeQty <= 0) {
      setStaffError(`ไม่สามารถหยิบสินค้าจากตำแหน่ง "${targetLocId}" ได้`);
      return;
    }

    const newAllocations = [
      ...existingPicks,
      { location_id: targetLocId, location_name: targetLocName, max_qty: availableLocStock, qty: takeQty },
    ];
    setSourceAllocations(newAllocations);
    setScannedFromLocation(targetLocId);

    const newPickedTotal = currentPickedTotal + takeQty;
    const newRemaining = Math.max(0, selectedTask.qty - newPickedTotal);

    setStaffScanSourceLocationInput("");

    if (newRemaining > 0) {
      setStaffSuccess(
        `ตรวจพบตำแหน่ง "${targetLocId}" มีสินค้า ${availableLocStock.toLocaleString()} ชิ้น (เลือกหยิบ ${takeQty.toLocaleString()} ชิ้น) ยังขาดอีก ${newRemaining.toLocaleString()} ชิ้น กรุณาสแกนตำแหน่งถัดไป`
      );
    } else {
      setStaffSuccess(
        `เลือกหยิบสินค้าครบตามจำนวน (${selectedTask.qty.toLocaleString()} ชิ้น) เรียบร้อย! สามารถปรับจำนวนในแต่ละตำแหน่ง หรือกดยืนยันเพื่อไปขั้นตอนถัดไป`
      );
    }
  };

  const handleUpdateSourceAllocationQty = (index: number, newQty: number) => {
    setStaffError("");
    setSourceAllocations((prev) => {
      const updated = [...prev];
      if (index >= 0 && index < updated.length) {
        const item = updated[index];
        const maxVal = item.max_qty || item.qty;
        const validQty = Math.max(1, Math.min(newQty, maxVal));
        updated[index] = { ...item, qty: validQty };
      }
      return updated;
    });
  };

  const handleProceedToDestStep = () => {
    if (!selectedTask) return;
    const totalPicked = sourceAllocations.reduce((sum, a) => sum + (a.qty || 0), 0);
    if (totalPicked < selectedTask.qty) {
      setStaffError(
        `สินค้าที่เลือกยังไม่ครบตามใบงาน (เลือกแล้ว: ${totalPicked.toLocaleString()} / ต้องการ: ${selectedTask.qty.toLocaleString()} ชิ้น) กรุณาสแกนตำแหน่งเพิ่ม`
      );
      return;
    }
    if (totalPicked > selectedTask.qty) {
      setStaffError(
        `จำนวนสินค้าที่ระบุ (${totalPicked.toLocaleString()} ชิ้น) เกินกว่าที่ต้องการย้าย (${selectedTask.qty.toLocaleString()} ชิ้น) กรุณาปรับลดจำนวนในช่องตัวเลข`
      );
      return;
    }

    setStaffError("");
    setStaffSuccess(
      `ตำแหน่งต้นทางถูกต้องครบถ้วน! ขั้นตอนถัดไป: สแกน/เลือกตำแหน่งปลายทางใน ${selectedTask.to_warehouse_name}`
    );

    isStepTransitioningRef.current = true;
    setTimeout(() => {
      isStepTransitioningRef.current = false;
    }, 500);

    const destWhId = normalizeWarehouseId(selectedTask.to_warehouse_id || "");
    fetch(`/api/locations?warehouse_id=${destWhId}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.success && Array.isArray(d.data) && d.data.length > 0) {
          setDestLocations(d.data.filter((l: Location) => l && l.active !== false));
        } else {
          setDestLocations(getDefaultLocationsForWarehouse(destWhId));
        }
      })
      .catch(() => {
        setDestLocations(getDefaultLocationsForWarehouse(destWhId));
      });

    setStaffStep(3);
    if (selectedTask?.id) {
      updateTransferTaskProgress(selectedTask.id, 3, "กำลังนำเข้าตำแหน่งปลายทาง", selectedTask.edit_revision);
    }
  };

  const handleRemoveSourceAllocation = (index: number) => {
    setSourceAllocations((prev) => prev.filter((_, i) => i !== index));
    setStaffSuccess("ลบรายการเลือกตำแหน่งเรียบร้อย");
  };

  const handleClearSourceAllocations = () => {
    setSourceAllocations([]);
    setStaffSuccess("ยกเลิกรายการตำแหน่งต้นทางทั้งหมดเรียบร้อย");
  };

  const handleVerifyDestinationLocationBarcode = async (scannedCode: string) => {
    if (!selectedTask) return;
    if (isStepTransitioningRef.current && !getCountPositions(selectedTask.to_warehouse_id)?.includes(scannedCode)) return;
    setStaffError("");
    setStaffSuccess("");

    const code = scannedCode.trim().toLowerCase();
    if (!code) {
      setStaffError(
        `กรุณาสแกนหรือระบุรหัสตำแหน่งปลายทางใน "${selectedTask.to_warehouse_name}"`
      );
      return;
    }

    const destWhId = normalizeWarehouseId(selectedTask.to_warehouse_id || "");
    let validLocs = (destLocations || []).filter(
      (l) => l && l.warehouse_id && normalizeWarehouseId(l.warehouse_id) === destWhId
    );

    // If local state hasn't loaded yet, fetch from API
    if (validLocs.length === 0) {
      try {
        const res = await fetch(`/api/locations?warehouse_id=${destWhId}`);
        const data = await res.json();
        if (data.success && Array.isArray(data.data) && data.data.length > 0) {
          validLocs = data.data.filter((l: Location) => l && l.active !== false);
          setDestLocations(validLocs);
        }
      } catch { }
    }

    if (validLocs.length === 0) {
      validLocs = getDefaultLocationsForWarehouse(destWhId);
    }

    const cleanCode = code.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");

    const matchedLoc = validLocs.find((loc) => {
      const locId = (loc.location_id || "").trim().toLowerCase();
      const locCode = (loc.location_code || "").trim().toLowerCase();
      const locName = (loc.location_name || "").trim().toLowerCase();
      const shelfCode = ((loc as unknown as { shelf_code?: string }).shelf_code || "").trim().toLowerCase();

      const cleanLocId = locId.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");
      const cleanLocCode = locCode.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");
      const cleanShelfCode = shelfCode.replace(/^loc-/, "").replace(/^wh-0?[0-9]-?/, "").replace(/[\s\-_#]/g, "");
      const cleanLocName = locName.replace(/[\s\-_#]/g, "");

      return (
        code === locId ||
        code === locCode ||
        code === locName ||
        code === shelfCode ||
        (cleanLocCode && cleanCode === cleanLocCode) ||
        (cleanShelfCode && cleanCode === cleanShelfCode) ||
        (cleanLocId && cleanCode === cleanLocId) ||
        (cleanLocName && cleanCode === cleanLocName)
      );
    });

    if (!matchedLoc) {
      const sampleNames = validLocs
        .map((l) => l.location_code || l.location_name)
        .filter(Boolean)
        .slice(0, 4)
        .join(", ");

      setScannedToLocation("");
      setStaffError(
        `ไม่พบตำแหน่ง/ชั้นวาง "${scannedCode}" ใน "${selectedTask.to_warehouse_name}" กรุณาสแกนชั้นวางที่มีอยู่จริงในโกดังนี้${sampleNames ? ` (เช่น ${sampleNames})` : ""}`
      );
      return;
    }

    const targetToLocId = (
      matchedLoc.location_code ||
      matchedLoc.location_name ||
      matchedLoc.location_id
    ).toUpperCase();

    setScannedToLocation(targetToLocId);
    setStaffScanDestLocationInput(targetToLocId);
    setStaffError("");
    setStaffSuccess(
      `สแกนชั้นวางปลายทาง "${targetToLocId}" ใน "${selectedTask.to_warehouse_name}" ถูกต้อง กรุณากดยืนยันการเบิก`
    );
  };

  const handleSubmitTransfer = async () => {
    if (!selectedTask || isSubmittingTransfer) return;
    const sourceRooms = getCountPositions(selectedTask.from_warehouse_id);
    if (sourceRooms && !sourceRooms.includes(staffScanSourceLocationInput)) {
      setStaffError("กรุณาเลือกห้องและชั้นที่หยิบสินค้าในโกดัง 5");
      return;
    }
    const sourceLocation = sourceRooms ? staffScanSourceLocationInput : sourceAllocations[0]?.location_id || scannedFromLocation;
    const targetToLocId = (scannedToLocation || staffScanDestLocationInput).trim().toUpperCase();
    if (!targetToLocId) {
      setStaffError(
        `กรุณาสแกนหรือระบุตำแหน่งปลายทางใน "${selectedTask.to_warehouse_name}" ก่อนกดยืนยัน`
      );
      return;
    }

    // Re-verify that target location actually exists in dest warehouse
    const destWhId = normalizeWarehouseId(selectedTask.to_warehouse_id || "");
    const validLocs = (destLocations || []).filter(
      (l) => l && l.warehouse_id && normalizeWarehouseId(l.warehouse_id) === destWhId
    );
    if (validLocs.length > 0) {
      const c = targetToLocId.toLowerCase().replace(/[\s\-_#]/g, "");
      const isRealLoc = validLocs.some((loc) => {
        const locId = (loc.location_id || "").toLowerCase().replace(/[\s\-_#]/g, "");
        const locCode = (loc.location_code || "").toLowerCase().replace(/[\s\-_#]/g, "");
        const locName = (loc.location_name || "").toLowerCase().replace(/[\s\-_#]/g, "");
        return c === locId || c === locCode || c === locName;
      });

      if (!isRealLoc) {
        setStaffError(
          `ตำแหน่ง "${targetToLocId}" ไม่ใช่ตำแหน่งจริงใน "${selectedTask.to_warehouse_name}" กรุณาสแกนตำแหน่งที่มีอยู่จริง`
        );
        return;
      }
    }

    setIsSubmittingTransfer(true);
    setStaffError("");
    setStaffSuccess("");

    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const storedToken =
        typeof window !== "undefined"
          ? sessionStorage.getItem("stockify_tab_token") ||
          localStorage.getItem("stockify_tab_token") ||
          (function () {
            try {
              return JSON.parse(sessionStorage.getItem("stockify_tab_session") || "{}")?.token;
            } catch {
              return null;
            }
          })()
          : null;

      if (storedToken) {
        headers["x-tab-token"] = storedToken;
        headers["Authorization"] = `Bearer ${storedToken}`;
      }

      // Progress now writes its own cell, so late PATCHes cannot overwrite submission.

      const res = await fetch(`/api/movements/transfer/${selectedTask.id}/submit`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          edit_revision: selectedTask.edit_revision ?? 0,
          from_location_id: sourceLocation,
          to_location_id: targetToLocId,
          source_allocations: sourceAllocations.length > 0 ? sourceAllocations.map(a => ({ location_id: a.location_id, qty: a.qty })) : undefined,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        if (res.status === 409) await fetchAndSyncTransferNotifications();
        throw new Error(json.error || json.message || "ส่งข้อมูลการเบิกสินค้าไม่สำเร็จ");
      }

      setStaffError("");
      const moverStaffName = tabUser?.name || "พนักงาน";
      const moverStaffId = tabUser?.id || "";
      markTransferWaitingApproval(selectedTask.id, {
        from_location_id: sourceLocation,
        to_location_id: targetToLocId,
        source_allocations: sourceAllocations.length > 0 ? sourceAllocations.map(a => ({ location_id: a.location_id, qty: a.qty })) : undefined,
        moved_by: moverStaffName,
        assigned_to_name: moverStaffName,
        assigned_to_user_id: moverStaffId,
      });
      setPendingTasks((prev) => prev.filter((t) => t.id !== selectedTask.id));
      setStaffStep(4);
      sourceStockSnapshotRef.current?.clear();
      // ไม่ต้องยิง updateTransferTaskProgress(4) ซ้ำ — submitTransferMove บันทึก step 4 + text
      // ลงชีตแล้ว และ markTransferWaitingApproval ด้านบนอัปเดต localStorage ให้ครบแล้ว
    } catch (err: unknown) {
      const message = err instanceof Error && err.message ? err.message : "ไม่สามารถส่งข้อมูลการเบิกสินค้าได้";
      setStaffError(`เกิดข้อผิดพลาด: ${message}`);
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  const onSubmit = async (data: TransferFormInput) => {
    setError("");

    if (data.from_warehouse_id === data.to_warehouse_id) {
      setError("โกดังต้นทางและโกดังปลายทางต้องไม่ซ้ำกัน");
      return;
    }

    let itemsToProcess = [...selectedItems];
    if (itemsToProcess.length === 0 && data.product_id) {
      const prod = activeProductList.find((p) => p.product_id === data.product_id);
      if (prod) {
        itemsToProcess.push({
          product_id: prod.product_id,
          product_name: prod.product_name,
          sku: prod.sku,
          barcode: prod.barcode,
          stock_qty: prod.quantity ?? prod.total_quantity ?? 0,
          qty: Number(data.qty) || 1,
        });
      }
    }

    if (itemsToProcess.length === 0) {
      setError("กรุณาค้นหาและเลือกสินค้าที่ต้องการโอนอย่างน้อย 1 รายการ");
      return;
    }

    for (const item of itemsToProcess) {
      const stockQty = item.stock_qty;
      if (stockQty !== undefined && stockQty !== null && item.qty > stockQty) {
        setError(`จำนวนที่จะโอนสำหรับ "${item.product_name}" (${item.qty} ชิ้น) เกินกว่าจำนวนที่มีในโกดังต้นทาง (คงเหลือ ${stockQty.toLocaleString()} ชิ้น)`);
        return;
      }
    }

    try {
      const fromWhName = warehouses.find((w) => w.warehouse_id === data.from_warehouse_id)?.warehouse_name || data.from_warehouse_id;
      const toWhName = warehouses.find((w) => w.warehouse_id === data.to_warehouse_id)?.warehouse_name || data.to_warehouse_id;

      const createdDocs: CreatedTransferDoc[] = [];
      const createdNotifs: TransferNotification[] = [];
      const errors: string[] = [];

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const storedToken =
        typeof window !== "undefined"
          ? sessionStorage.getItem("stockify_tab_token") ||
          localStorage.getItem("stockify_tab_token") ||
          (function () {
            try {
              return JSON.parse(sessionStorage.getItem("stockify_tab_session") || "{}")?.token;
            } catch {
              return null;
            }
          })()
          : null;

      if (storedToken) {
        headers["x-tab-token"] = storedToken;
        headers["Authorization"] = `Bearer ${storedToken}`;
      }

      // ใช้ base key เดิมของชุดข้อมูลที่กำลังส่ง — retry หลัง network ชลอจะได้ key เดิม
      // (server ตอบ replay แทนการสร้างใบเบิกซ้ำ) ไม่สร้าง key ใหม่ต่อ attempt
      const baseIdemKey = idempotencyBaseKeyRef.current;
      const creatorId = tabUser?.id || "admin";
      const creatorName = tabUser?.name || "ผู้สร้างรายการ";
      const docDateVal = data.document_date && data.document_date.trim() ? data.document_date.trim() : new Date().toISOString().slice(0, 10);

      // Process all items in parallel concurrently for maximum speed
      const createResults = await Promise.all(
        itemsToProcess.map(async (item, i) => {
          try {
            const itemKey = `trf-${baseIdemKey}-${i}`;
            const res = await fetch("/api/movements/transfer", {
              method: "POST",
              headers,
              body: JSON.stringify({
                ...data,
                product_id: item.product_id,
                sku: item.sku,
                barcode: item.barcode,
                product_name: item.product_name,
                from_location_id: item.location || "",
                qty: Math.max(1, item.qty || 1),
                moved_by: "",
                assigned_to_user_id: "",
                assigned_to_name: "",
                created_by: creatorId,
                created_by_name: creatorName,
                document_date: docDateVal,
                idempotency_key: itemKey,
              }),
            });

            const json = await res.json();
            if (!res.ok || !json.success || !json.data) {
              const rawErrMsg = String(json.error || json.message || "สร้างใบเบิกสินค้าไม่สำเร็จ");
              // IdempotencyConflictError / IdempotencyInProgressError — ห้ามสร้าง key ใหม่
              const isIdempotencyBusy =
                rawErrMsg.includes("ถูกใช้ไปแล้วกับข้อมูลอื่น") || rawErrMsg.includes("กำลังประมวลผลอยู่");
              const errMsg = isIdempotencyBusy
                ? `"${item.product_name}": รายการถูกบันทึกไปแล้วหรือกำลังประมวลผล กรุณารอสักครู่`
                : `"${item.product_name}": ${rawErrMsg}`;
              return { error: errMsg, doc: null, notif: null };
            }

            const realDoc = json.data as CreatedTransferDoc;
            const notif: TransferNotification = {
              id: realDoc.document_id,
              doc_no: realDoc.document_no || `TRF-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`,
              product_id: item.product_id,
              sku: item.sku || item.product_id,
              product_name: item.product_name || `สินค้า ${item.product_id}`,
              barcode: item.barcode || "",
              from_location_id: item.location || "",
              location_code: item.location || "",
              qty: item.qty,
              from_warehouse_id: data.from_warehouse_id,
              from_warehouse_name: fromWhName,
              to_warehouse_id: data.to_warehouse_id,
              to_warehouse_name: toWhName,
              created_by: tabUser?.id || "admin",
              created_by_name: tabUser?.name || (tabUser?.role === "ADMIN" ? "ผู้ดูแลระบบ (Admin)" : "Admin"),
              created_at: realDoc.created_at || new Date().toISOString(),
              status: "PENDING",
              moved_by: "",
              assigned_to_user_id: "",
              assigned_to_name: "",
            };

            saveTransferNotification(notif);
            return { error: null, doc: realDoc, notif };
          } catch {
            return { error: `"${item.product_name}": เกิดข้อผิดพลาดในการเชื่อมต่อ`, doc: null, notif: null };
          }
        })
      );

      for (const res of createResults) {
        if (res.error) {
          errors.push(res.error);
        }
        if (res.doc) {
          createdDocs.push(res.doc);
        }
        if (res.notif) {
          createdNotifs.push(res.notif);
        }
      }

      if (errors.length > 0) {
        if (createdDocs.length === 0) {
          setError(`ไม่สามารถสร้างใบเบิกสินค้าได้:\n${errors.join("\n")}`);
          return;
        }
        setError(`สร้างสำเร็จ ${createdDocs.length} รายการ แต่พบข้อผิดพลาดในบางรายการ:\n${errors.join("\n")}`);
      }

      // ส่งสำเร็จ (ทั้งชุดหรือบางส่วน) → สร้าง base key ใหม่สำหรับชุดถัดไป
      // กัน key เดิมโดน server ตอบ replay แทนการสร้างรายการใหม่ที่ข้อมูลเหมือนเดิม
      if (createdDocs.length > 0) {
        idempotencyBaseKeyRef.current = uuidv4();
      }

      refreshData();
      setSelectedItems([]);
      setValue("product_id", "");
      setValue("qty", 1);
      setError("");
      setSuccessMessage(`สร้างรายการเบิกสินค้าสำเร็จ ${createdDocs.length} รายการ (บันทึกใน "รายการที่ต้องไปเบิก" เรียบร้อยแล้ว)`);
      setSelectedTask(null);
      setStaffStep(1);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "ไม่สามารถเชื่อมต่อระบบได้ กรุณาลองใหม่อีกครั้ง";
      setError(msg);
    }
  };

  const resetForm = () => {
    refreshData();
    setSubmitted(false);
    idempotencyBaseKeyRef.current = uuidv4();
    reset({
      from_warehouse_id: activeWhId,
      to_warehouse_id: activeWhId === "wh-1" || activeWhId === "wh-01" ? "wh-2" : "wh-1",
      product_id: "",
      qty: 1,
      moved_by: "",
      document_date: new Date().toISOString().slice(0, 10),
      reference_no: "",
      note: "",
      idempotency_key: idempotencyBaseKeyRef.current,
    });
  };

  return {
    activeMode,
    setActiveMode,
    tabUser,
    form,
    register,
    handleSubmit,
    watch,
    setValue,
    errors,
    isSubmitting,
    submitted,
    error,
    setError,
    pendingTasks,
    waitingApprovalTasks,
    approvingId,
    cancellingId,
    isCleaningUp,
    selectedTask,
    setSelectedTask,
    staffStep,
    setStaffStep,
    staffScanProductInput,
    setStaffScanProductInput,
    staffScanSourceLocationInput,
    setStaffScanSourceLocationInput,
    staffScanDestLocationInput,
    setStaffScanDestLocationInput,
    sourceLocations,
    destLocations,
    staffError,
    staffSuccess,
    staffProductInputRef,
    staffSourceLocationInputRef,
    staffDestLocationInputRef,
    staffList,
    fromWhProducts,
    selectedItems,
    addTransferItem,
    updateItemQty,
    removeItem,
    clearItems,
    watchProduct,
    watchFromWh,
    watchToWh,
    watchQty,
    watchMovedBy,
    selectedProduct,
    handleCleanupHistory,
    handleCancelTransfer,
    handleApproveTransfer,
    handleRejectTransfer,
    sourceAllocations,
    handleUpdateSourceAllocationQty,
    handleProceedToDestStep,
    handleRemoveSourceAllocation,
    handleClearSourceAllocations,
    handleVerifyProductBarcode,
    handleVerifySourceLocationBarcode,
    handleVerifyDestinationLocationBarcode,
    handleSubmitTransfer,
    scannedToLocation,
    setScannedToLocation,
    isSubmittingTransfer,
    successMessage,
    setSuccessMessage,
    onSubmit,
    resetForm,
    actionError,
    clearActionError,
    confirmDialogElement,
  };
}

"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { useForm, useFieldArray } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ReceiveDocumentSchema, type ReceiveDocumentInput } from "@/types/api";
import type { Location, Product } from "@/types/models";
import { v4 as uuidv4 } from "uuid";
import { useScanFeedback } from "@/hooks/use-scan-feedback";
import type { ScanFeedback } from "@/components/scanner/ScanFeedbackBanner";

import { detectWarehouseCode, getWarehouseName } from "@/lib/warehouse-utils";
import { useTabAuth } from "@/context/TabAuthContext";
import type { ReceivingPlanView } from "./use-receiving-plans";
import { normalizeReceiveScanCode, normalizeWhId } from "@/features/receive/utils";

export const RECEIVE_DRAFT_KEY = "stockify_receive_draft_v2";
// draft รุ่นก่อนหน้า — อ่านยกมาเป็น v2 แล้วลบทิ้ง จะได้ไม่เสียรายการค้างอยู่ตอนอัปเดตระบบ
const LEGACY_RECEIVE_DRAFT_KEY = "stockify_receive_draft_v1";

export interface ReceiveDraftData {
  warehouse_id: string;
  document_date: string;
  lines: ReceiveDocumentInput["lines"];
  step: 1 | 2;
  // เซสชัน "รับตามแผน" — เก็บ snapshot ไว้กู้คืนโหมดแผนได้แม้ออฟไลน์
  plan?: { document_id: string; snapshot: ReceivingPlanView } | null;
  confirmed_lines?: Record<number, boolean>;
  location_inputs?: Record<number, string>;
}

export interface RestoredDraftInfo {
  lineCount: number;
  planNo?: string;
}

// อ่าน draft จาก localStorage — v2 ก่อน ถ้าไม่มีให้ยก v1 ขึ้นมา (เฉพาะ lines/step/date)
function readReceiveDraft(): ReceiveDraftData | null {
  try {
    const saved = localStorage.getItem(RECEIVE_DRAFT_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && Array.isArray(parsed.lines)) return parsed as ReceiveDraftData;
      return null;
    }
    const legacy = localStorage.getItem(LEGACY_RECEIVE_DRAFT_KEY);
    if (legacy) {
      localStorage.removeItem(LEGACY_RECEIVE_DRAFT_KEY);
      const parsed = JSON.parse(legacy);
      if (parsed && Array.isArray(parsed.lines) && parsed.lines.length > 0) {
        return {
          warehouse_id: parsed.warehouse_id,
          document_date: parsed.document_date,
          lines: parsed.lines,
          step: parsed.step === 2 ? 2 : 1,
        };
      }
    }
  } catch (e) {
    console.warn("[Receive Page] Failed to read draft:", e);
  }
  return null;
}

// กรองค่า index-keyed state ที่เก็บใน draft ให้เหลือเฉพาะชนิดข้อมูลที่ถูกต้อง
function sanitizeIndexRecord<T>(raw: unknown, check: (v: unknown) => v is T): Record<number, T> {
  const out: Record<number, T> = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const idx = Number(k);
      if (Number.isInteger(idx) && idx >= 0 && check(v)) out[idx] = v;
    }
  }
  return out;
}

const isString = (v: unknown): v is string => typeof v === "string";
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";

// Re-key index-based state (locationInputs/confirmedLines) after line order changes.
// map() returns the new index for an old index, or null when the entry is dropped.
function remapIndexState<T>(prev: Record<number, T>, map: (i: number) => number | null): Record<number, T> {
  const next: Record<number, T> = {};
  for (const [k, v] of Object.entries(prev)) {
    const target = map(Number(k));
    if (target === null) continue;
    next[target] = v;
  }
  return next;
}

function shortName(name: string, max = 32): string {
  return name.length > max ? `${name.slice(0, max).trimEnd()}…` : name;
}

// รับสินค้า: ต้องตรงกันทุกหลัก (บาร์โค้ด/SKU/product id) — ห้ามจับคู่บางส่วน
function matchesProductExact(p: Product, code: string): boolean {
  const c = code.trim().toLowerCase();
  return (
    (!!p.barcode && p.barcode.trim().toLowerCase() === c) ||
    (!!p.sku && p.sku.trim().toLowerCase() === c) ||
    (!!p.product_id && p.product_id.trim().toLowerCase() === c) ||
    (!!p.product_id && p.product_id.trim().toLowerCase() === `prod-${c}`)
  );
}

function normSkuCode(v?: string): string {
  return (v || "").trim().toLowerCase().replace(/^prod-/, "").replace(/[\s\-_]/g, "");
}

// หารายการในแผนที่ตรงกับสินค้าที่สแกน (เทียบ product_id / SKU / บาร์โค้ด)
function findPlanLineInPlan(plan: ReceivingPlanView, product: Product) {
  return plan.lines.find(
    (pl) =>
      pl.product_id === product.product_id ||
      (pl.sku && product.sku && normSkuCode(pl.sku) === normSkuCode(product.sku)) ||
      (pl.barcode &&
        product.barcode &&
        pl.barcode.trim().toLowerCase() === product.barcode.trim().toLowerCase())
  );
}

export interface UseReceiveMovementOptions {
  activeWhId: string;
  setActiveWhId?: (whId: string) => void;
  locations: Location[];
  products: Product[];
  setLocations?: React.Dispatch<React.SetStateAction<Location[]>>;
  setProducts: React.Dispatch<React.SetStateAction<Product[]>>;
  refreshWarehouseData: () => void;
}

export function useReceiveMovement({
  activeWhId,
  setActiveWhId,
  locations,
  products,
  setLocations,
  setProducts,
  refreshWarehouseData,
}: UseReceiveMovementOptions) {
  const { user } = useTabAuth();
  const [step, setStep] = useState<1 | 2>(1);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [barcodeInput, setBarcodeInput] = useState("");
  const [scanFeedback, setScanFeedback] = useScanFeedback();
  const [lastScannedId, setLastScannedId] = useState<string | null>(null);
  const [locationInputs, setLocationInputs] = useState<Record<number, string>>({});
  const [confirmedLines, setConfirmedLines] = useState<Record<number, boolean>>({});
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  // โหมดรับตามแผน: ไม่ null = กำลังรับสินค้า "ตามแผนรับสินค้า" นี้อยู่
  const [activePlan, setActivePlan] = useState<ReceivingPlanView | null>(null);
  // ตั้งค่าครั้งเดียวหลังกู้คืน draft จาก session ก่อน — ใช้แสดงแบนเนอร์ "กู้คืนรายการค้างไว้"
  const [restoredInfo, setRestoredInfo] = useState<RestoredDraftInfo | null>(null);

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const isProcessingRef = useRef(false);

  const form = useForm<ReceiveDocumentInput>({
    resolver: zodResolver(ReceiveDocumentSchema) as any,
    defaultValues: {
      warehouse_id: activeWhId,
      document_date: new Date().toISOString().slice(0, 10),
      idempotency_key: uuidv4(),
      lines: [] as unknown as ReceiveDocumentInput["lines"],
    },
  });

  const { register, control, handleSubmit, watch, getValues, setValue, reset, formState: { errors, isSubmitting } } = form;
  const { fields, insert, remove, move } = useFieldArray({ control, name: "lines" });
  const watchLines = watch("lines");

  // Inserting a row shifts both form rows and their index-based UI state.
  // A new product must never inherit another product's location or confirmation.
  const insertLine = useCallback((index: number, line: ReceiveDocumentInput["lines"][number]) => {
    insert(index, line);
    const shift = (i: number): number => i >= index ? i + 1 : i;
    setLocationInputs((prev) => remapIndexState(prev, shift));
    setConfirmedLines((prev) => remapIndexState(prev, shift));
  }, [insert]);

  // Remove a line AND remap index-keyed state (locationInputs/confirmedLines) so values
  // of the removed line can never leak onto a different line after indices shift
  const removeLine = useCallback((index: number) => {
    remove(index);
    const shift = (i: number): number | null => (i === index ? null : i > index ? i - 1 : i);
    setLocationInputs((prev) => remapIndexState(prev, shift));
    setConfirmedLines((prev) => remapIndexState(prev, shift));
  }, [remove]);

  // Latest scan wins: move the just-scanned line to the top of the list, carrying its
  // index-keyed state along so location/confirmed status stay attached to the same line
  const moveLineToTop = useCallback((fromIdx: number) => {
    if (fromIdx <= 0) return;
    move(fromIdx, 0);
    const toTop = (i: number): number | null => (i === fromIdx ? 0 : i < fromIdx ? i + 1 : i);
    setLocationInputs((prev) => remapIndexState(prev, toTop));
    setConfirmedLines((prev) => remapIndexState(prev, toTop));
  }, [move]);

  // Both barcode scanning and search selection receive one pack. Quantities stay
  // in the product's base unit, including manually entered and split quantities.
  const addProductPack = useCallback((product: Product) => {
    const pid = product.product_id || product.sku;
    const size = product.units_per_carton;
    const packSize = typeof size === "number" && Number.isInteger(size) && size > 0 ? size : 0;
    const lines = getValues("lines") || [];
    const index = lines.findIndex((line) => line.product_id === pid);
    let boxes = 1;
    let qty = packSize;
    if (index >= 0) {
      const line = lines[index];
      boxes = (Number(line.boxes) || 1) + 1;
      qty = (Number(line.qty) || 0) + packSize;
      setValue(`lines.${index}.boxes`, boxes, { shouldValidate: true, shouldDirty: true });
      if (packSize > 0) {
        const extras = (line.extra_qtys || []).reduce((sum, value) => sum + (Number(value) || 1), 0);
        const primary = typeof line.primary_qty === "number"
          ? line.primary_qty : Math.max(0, (Number(line.qty) || 0) - extras);
        setValue(`lines.${index}.qty`, qty, { shouldValidate: true, shouldDirty: true });
        setValue(`lines.${index}.primary_qty`, primary + packSize, { shouldValidate: true, shouldDirty: true });
        setConfirmedLines((prev) => ({ ...prev, [index]: false }));
      }
      moveLineToTop(index);
    } else {
      insertLine(0, {
        product_id: pid, location_id: "", extra_locations: [], extra_qtys: [],
        location_allocations: [], boxes, qty, barcode: product.barcode || product.sku || "",
      });
      setError("");
    }
    return packSize > 0
      ? `เพิ่ม 1 กล่อง (${packSize} ${product.base_unit}) — รวม ${qty} ${product.base_unit}`
      : `รวม ${boxes} กล่อง — ยังไม่มีจำนวนบรรจุ กรุณากรอกจำนวนเอง`;
  }, [getValues, setValue, moveLineToTop, insertLine]);

  // Keep warehouse_id in form in sync with active warehouse
  useEffect(() => {
    if (activeWhId) {
      setValue("warehouse_id", activeWhId, { shouldValidate: true });
    }
  }, [activeWhId, setValue]);

  // Restore draft from localStorage on mount — only if the draft belongs to the same warehouse
  useEffect(() => {
    if (typeof window === "undefined") return;
    const parsed = readReceiveDraft();
    if (!parsed) return;
    if (parsed.warehouse_id && activeWhId && normalizeWhId(parsed.warehouse_id) !== normalizeWhId(activeWhId)) {
      // Draft was made for another warehouse — discard it instead of mixing lines across warehouses
      localStorage.removeItem(RECEIVE_DRAFT_KEY);
      return;
    }
    if (parsed.lines && Array.isArray(parsed.lines) && parsed.lines.length > 0) {
      setValue("lines", parsed.lines, { shouldValidate: true });
      if (parsed.step) setStep(parsed.step);
      if (parsed.document_date) setValue("document_date", parsed.document_date);
      if (parsed.confirmed_lines) setConfirmedLines(sanitizeIndexRecord(parsed.confirmed_lines, isBoolean));
      if (parsed.location_inputs) setLocationInputs(sanitizeIndexRecord(parsed.location_inputs, isString));
      // เซสชันรับตามแผน — กลับเข้าโหมดแผนเดิมพร้อมรายการที่สแกนค้างไว้
      if (parsed.plan?.snapshot) {
        setActivePlan(parsed.plan.snapshot);
        setRestoredInfo({ lineCount: parsed.lines.length, planNo: parsed.plan.snapshot.document_no });
      } else {
        setRestoredInfo({ lineCount: parsed.lines.length });
      }
    }
  }, [setValue, activeWhId]);

  // Save draft to localStorage — ทั้งโหมดรับทั่วไปและรับตามแผน
  // (ออกจากหน้า/รีเฟรช/ปิดแอปแล้วกลับมา รายการที่สแกนไว้ยังอยู่ครบ)
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (submitted) {
      localStorage.removeItem(RECEIVE_DRAFT_KEY);
      return;
    }
    if (!watchLines || watchLines.length === 0) {
      // เซสชันว่าง (แม้เข้าโหมดแผนแล้วยังไม่สแกน) ไม่มีอะไรต้องกู้คืน — ลบ draft เก่าทิ้ง
      localStorage.removeItem(RECEIVE_DRAFT_KEY);
      return;
    }
    try {
      const draft: ReceiveDraftData = {
        warehouse_id: activeWhId,
        document_date: watch("document_date"),
        lines: watchLines,
        step,
        plan: activePlan ? { document_id: activePlan.document_id, snapshot: activePlan } : null,
        confirmed_lines: confirmedLines,
        location_inputs: locationInputs,
      };
      localStorage.setItem(RECEIVE_DRAFT_KEY, JSON.stringify(draft));
    } catch (e) {
      console.warn("[Receive Page] Failed to save draft:", e);
    }
  }, [watchLines, activeWhId, step, watch, submitted, activePlan, confirmedLines, locationInputs]);

  // Restoring a draft only brings back the line rows. Products scanned in the previous
  // session may not be in the warehouse product list after a refresh (refreshData
  // replaces the list with warehouse-scoped products, e.g. zero-stock items are absent),
  // so the card would fall back to "สินค้าใหม่" — re-fetch those from the product master.
  const attemptedResolveRef = useRef<Set<string>>(new Set());
  const lastProductsRef = useRef(products);
  useEffect(() => {
    if (lastProductsRef.current !== products) {
      lastProductsRef.current = products;
      // The list was replaced/reloaded (or we merged a product) — allow retrying lines
      // that previously failed to resolve
      attemptedResolveRef.current = new Set();
    }
    const lines = watchLines || [];
    if (lines.length === 0) return;

    const unresolved = lines.filter((l) => {
      const pid = (l.product_id || "").trim().toLowerCase();
      if (!pid || attemptedResolveRef.current.has(pid)) return false;
      return !(products || []).some((p) =>
        p.product_id.toLowerCase() === pid ||
        p.sku.toLowerCase() === pid ||
        (p.barcode && p.barcode.trim().toLowerCase() === pid) ||
        p.product_id.toLowerCase() === `prod-${pid}`
      );
    });
    if (unresolved.length === 0) return;

    const controller = new AbortController();
    const codes = [...new Set(unresolved.map((line) => (line.product_id || "").trim()))];
    codes.forEach((code) => attemptedResolveRef.current.add(code.toLowerCase()));
    // Resolve all draft lines with one master read and one state update. Updating
    // products inside a sequential loop used to cancel and restart that loop.
    (async () => {
      try {
        const res = await fetch("/api/products?master_only=true", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        });
        const json = await res.json();
        if (controller.signal.aborted || !json.success) return;
        const list: Product[] = Array.isArray(json.data) ? json.data : json.data?.items || [];
        const resolved = codes.flatMap((code) => {
          const exact = list.find((p) => matchesProductExact(p, code));
          return exact ? [exact] : [];
        });
        if (resolved.length > 0) {
          setProducts((prev) => {
            const ids = new Set(prev.map((p) => p.product_id));
            const additions = resolved.filter((p) => {
              if (ids.has(p.product_id)) return false;
              ids.add(p.product_id);
              return true;
            });
            return additions.length > 0 ? [...additions, ...prev] : prev;
          });
        }
      } catch (e) {
        if (!controller.signal.aborted) console.error("[Receive Page] Draft product resolve error:", e);
      }
    })();
    return () => {
      controller.abort();
      codes.forEach((code) => attemptedResolveRef.current.delete(code.toLowerCase()));
    };
  }, [watchLines, products, setProducts]);

  const toggleConfirmLine = (i: number) => {
    const isCurrentlyConfirmed = !!confirmedLines[i];
    if (!isCurrentlyConfirmed) {
      const val = locationInputs[i] || watchLines?.[i]?.location_id || "";
      if (val.trim()) {
        handleScanLocationForLine(i, val);
      }
      setConfirmedLines((prev) => ({ ...prev, [i]: true }));
    } else {
      setConfirmedLines((prev) => ({ ...prev, [i]: false }));
    }
  };

  const handleAddLocationForProduct = (index: number) => {
    const currentLine = watchLines[index];
    if (!currentLine) return;
    insertLine(index + 1, {
      product_id: currentLine.product_id,
      location_id: "",
      extra_locations: [],
      extra_qtys: [],
      location_allocations: [],
      boxes: 1,
      qty: 0,
      barcode: currentLine.barcode || "",
    });
  };

  const handleScanLocationForLine = async (lineIdx: number, rawCode: string, playSound = false) => {
    const reportFeedback = (result: ScanFeedback) => setScanFeedback(result, playSound);
    const rawTrimmed = (rawCode || "").trim();
    if (!rawTrimmed) return;
    const trimmed = rawTrimmed.toLowerCase();
    const finalLocCode = rawTrimmed.toUpperCase();

    let matchedLoc = locations.find((l) => {
      const shelfCode = ((l as unknown as { shelf_code?: string }).shelf_code || "").trim().toLowerCase();
      const locCode = (l.location_code || "").trim().toLowerCase();
      const locId = (l.location_id || "").trim().toLowerCase();
      const locName = (l.location_name || "").trim().toLowerCase();
      return (
        locCode === trimmed ||
        locId === trimmed ||
        (shelfCode && shelfCode === trimmed) ||
        locName === trimmed
      );
    });

    if (!matchedLoc) {
      try {
        const res = await fetch(`/api/locations?warehouse_id=${encodeURIComponent(activeWhId || "")}`);
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          const freshLocations: Location[] = json.data;
          if (setLocations) setLocations(freshLocations);
          matchedLoc = freshLocations.find((l) => {
            const shelfCode = ((l as unknown as { shelf_code?: string }).shelf_code || "").trim().toLowerCase();
            const locCode = (l.location_code || "").trim().toLowerCase();
            const locId = (l.location_id || "").trim().toLowerCase();
            const locName = (l.location_name || "").trim().toLowerCase();
            return (
              locCode === trimmed ||
              locId === trimmed ||
              (shelfCode && shelfCode === trimmed) ||
              locName === trimmed
            );
          });
        }
      } catch (e) {
        console.error("Location search error:", e);
      }
    }

    if (!matchedLoc) {
      // Unknown shelf: reject instead of silently creating a phantom location
      reportFeedback({
        type: "error",
        title: "ไม่พบตำแหน่งนี้ในโกดัง",
        message: `"${rawTrimmed.toUpperCase()}" ไม่อยู่ในรายการตำแหน่ง — กรุณาเช็ค QR ชั้นวางหรือเพิ่มตำแหน่งในระบบก่อน`,
      });
      setTimeout(() => setScanFeedback(null), 4000);
      return;
    }

    const finalLocId = matchedLoc.shelf_code && matchedLoc.shelf_code.trim().toLowerCase() === trimmed
      ? matchedLoc.shelf_code.toUpperCase()
      : (matchedLoc.location_code && matchedLoc.location_code.trim().toLowerCase() === trimmed
          ? matchedLoc.location_code.toUpperCase()
          : finalLocCode);

    setValue(`lines.${lineIdx}.location_id`, finalLocId, { shouldValidate: true, shouldDirty: true });
    setLocationInputs((prev) => ({ ...prev, [lineIdx]: finalLocId }));
    reportFeedback({
      type: "success",
      title: "บันทึกตำแหน่งแล้ว",
      message: finalLocId,
    });
  };

  const handleScanBarcode = useCallback(async (rawCode: string, playSound = false) => {
    const reportFeedback = (result: ScanFeedback) => setScanFeedback(result, playSound);
    const code = normalizeReceiveScanCode(rawCode);
    const trimmed = code.trim().toLowerCase();
    if (!trimmed) return;

    if (isProcessingRef.current) return;
    isProcessingRef.current = true;

    setBarcodeInput("");
    if (barcodeInputRef.current) barcodeInputRef.current.value = "";
    setScanFeedback(null);

    // 0. Check if scanned code is a Warehouse Barcode (e.g. WH-01..WH-05, WH1..WH5, โกดัง1..5)
    const detectedWh = detectWarehouseCode(code);
    if (detectedWh) {
      // กำลังรับตามแผนอยู่ — ห้ามสลับโกดังกลางคัน (เอกสารรับต้องอยู่โกดังเดียวกับแผน)
      if (activePlan) {
        reportFeedback({
          type: "error",
          title: "กำลังรับสินค้าตามแผนอยู่",
          message: `แผน ${activePlan.document_no} เป็นของ${activePlan.warehouse_name} — กด "ออกจากโหมดแผน" ก่อนจึงจะสลับโกดังได้`,
        });
        setBarcodeInput("");
        setTimeout(() => setScanFeedback(null), 5000);
        isProcessingRef.current = false;
        return;
      }
      if (setActiveWhId) {
        setActiveWhId(detectedWh);
      }
      reportFeedback({
        type: "success",
        title: "สลับโกดังแล้ว",
        message: getWarehouseName(detectedWh),
      });
      isProcessingRef.current = false;
      return;
    }

    // Step 1: Product match — exact code only, no partial matching
    let matched = (products || []).find((p) => matchesProductExact(p, trimmed));

    if (!matched) {
      try {
        const res = await fetch(`/api/products?search=${encodeURIComponent(code.trim())}&master_only=true`);
        const json = await res.json();
        if (json.success) {
          const list: Product[] = Array.isArray(json.data) ? json.data : json.data?.items || [];
          const exact = list.find((p) => matchesProductExact(p, trimmed));
          if (exact) {
            matched = exact;
            setProducts((prev) => {
              const exists = (prev || []).some((p) => p.product_id === matched!.product_id);
              return exists ? prev : [matched!, ...(prev || [])];
            });
          }
        }
      } catch (e) {
        console.error("Fetch product error:", e);
      }
    }

    // A product scan adds one pack using the configured base-unit quantity.
    if (matched) {
      const pid = matched.product_id || matched.sku;

      // โหมดรับตามแผน — นโยบายเข้มงวด: รับได้เฉพาะสินค้าที่อยู่ในแผน
      // (เซิร์ฟเวอร์บังคับซ้ำอีกชั้นใน receive-stock — นี่คือชั้น UX)
      const planLine = activePlan ? findPlanLineInPlan(activePlan, matched) : undefined;
      if (activePlan && !planLine) {
        reportFeedback({
          type: "error",
          title: "สินค้าไม่อยู่ในแผนรับสินค้า",
          message: `[${matched.sku}] ${shortName(matched.product_name)} ไม่ได้อยู่ในแผน ${activePlan.document_no} — รับตามแผนได้เฉพาะสินค้าในแผน หากของจริงมาเกินแผนกรุณาแจ้งแอดมินปรับแผนก่อน`,
          scannedCode: code.trim(),
        });
        setBarcodeInput("");
        setTimeout(() => setScanFeedback(null), 5000);
        isProcessingRef.current = false;
        return;
      }

      const currentLines = getValues("lines") || [];

      // แสดงเป้าแผนใน feedback และเตือนเมื่อยอดรวมแตะ/เกินเป้า (ยังบันทึกได้ตามของจริง)
      let planSuffix = "";
      if (planLine && typeof planLine.expected_qty === "number") {
        const inFormQty = currentLines
          .filter((l) => l.product_id === pid)
          .reduce((s, l) => s + (Number(l.qty) || 0), 0);
        const alreadyCounted = (planLine.received_qty || 0) + inFormQty + (matched.units_per_carton || 0);
        const unit = matched.base_unit || "ชิ้น";
        planSuffix = ` — เป้าแผน ${planLine.expected_qty} ${unit} รับไปแล้ว ${planLine.received_qty || 0} ${unit}`;
        if (alreadyCounted > planLine.expected_qty) {
          planSuffix = ` — ยอดรับรวม ${alreadyCounted} ${unit} เกินเป้าแผน ${planLine.expected_qty} ${unit} กรุณาตรวจจำนวนจริง`;
        } else if (alreadyCounted === planLine.expected_qty) {
          planSuffix = ` — ยอดรับรวม ${alreadyCounted} ${unit} ครบเป้าแผน`;
        }
      }

      const feedback = addProductPack(matched);
      reportFeedback({
        type: "success",
        title: `${feedback}${planSuffix}`,
        message: `[${matched.sku}] ${shortName(matched.product_name)}`,
      });

      setLastScannedId(pid);
      setBarcodeInput("");
      setTimeout(() => {
        setScanFeedback(null);
      }, 4000);
      isProcessingRef.current = false;
      return;
    }

    // Step 2: Location Scanning Check (ONLY executed if NO Product matched!)
    let matchedLoc = locations.find((l) => {
      const shelfCode = ((l as unknown as { shelf_code?: string }).shelf_code || "").trim().toLowerCase();
      const locCode = (l.location_code || "").trim().toLowerCase();
      const locId = (l.location_id || "").trim().toLowerCase();
      const locName = (l.location_name || "").trim().toLowerCase();
      return (
        (locCode && locCode === trimmed) ||
        (locId && locId === trimmed) ||
        (shelfCode && shelfCode === trimmed) ||
        (locName && locName === trimmed)
      );
    });

    // Only structural location-code prefixes count as a location barcode — generic
    // patterns like "a12"/"12ab" also match product SKUs and must NOT be treated as shelves
    const looksLikeLocationCode = /^(loc|shelf|rack|bin|slf)[-_]/i.test(trimmed);

    if (matchedLoc || looksLikeLocationCode) {
      const currentLines = watchLines || [];
      if (currentLines.length > 0) {
        const rawTrimmed = code.trim();
        const finalLocCode = rawTrimmed.toUpperCase();

        // Master may be stale (location recently added) — refetch once before rejecting
        if (!matchedLoc) {
          try {
            const res = await fetch(`/api/locations?warehouse_id=${encodeURIComponent(activeWhId || "")}`);
            const json = await res.json();
            if (json.success && Array.isArray(json.data)) {
              const freshLocations: Location[] = json.data;
              if (setLocations) setLocations(freshLocations);
              matchedLoc = freshLocations.find((l) => {
                const shelfCode = ((l as unknown as { shelf_code?: string }).shelf_code || "").trim().toLowerCase();
                const locCode = (l.location_code || "").trim().toLowerCase();
                const locId = (l.location_id || "").trim().toLowerCase();
                return (
                  (locCode && locCode === trimmed) ||
                  (locId && locId === trimmed) ||
                  (shelfCode && shelfCode === trimmed)
                );
              });
            }
          } catch (e) {
            console.error("Location search error:", e);
          }
        }

        if (!matchedLoc) {
          // Unknown shelf: reject instead of silently creating a phantom location
          reportFeedback({
            type: "error",
            title: "ไม่พบตำแหน่งนี้ในโกดัง",
            message: `"${finalLocCode}" ไม่อยู่ในรายการตำแหน่ง — กรุณาเช็ค QR ชั้นวางหรือเพิ่มตำแหน่งในระบบก่อน`,
          });
          setBarcodeInput("");
          setTimeout(() => setScanFeedback(null), 4000);
          isProcessingRef.current = false;
          return;
        }

        const finalLocId = matchedLoc.shelf_code && matchedLoc.shelf_code.trim().toLowerCase() === trimmed
          ? matchedLoc.shelf_code.toUpperCase()
          : (matchedLoc.location_code && matchedLoc.location_code.trim().toLowerCase() === trimmed
              ? matchedLoc.location_code.toUpperCase()
              : finalLocCode);

        const firstEmptyLocIdx = currentLines.findIndex(
          (l) => !l.location_id || !l.location_id.trim()
        );
        const firstUnconfirmed = currentLines.findIndex(
          (_, idx) => !confirmedLines[idx] && (idx === 0 || confirmedLines[idx - 1])
        );
        const targetIdx = firstEmptyLocIdx !== -1 ? firstEmptyLocIdx : (firstUnconfirmed !== -1 ? firstUnconfirmed : 0);
        const targetLine = currentLines[targetIdx];

        const currentExtras: string[] = Array.isArray((targetLine as any).extra_locations)
          ? [...(targetLine as any).extra_locations]
          : [];
        const currentQtys: number[] = Array.isArray((targetLine as any).extra_qtys)
          ? [...(targetLine as any).extra_qtys]
          : [];
        const primaryLoc = (targetLine.location_id || "").trim();

        if (!primaryLoc) {
          setValue(`lines.${targetIdx}.location_id`, finalLocId, { shouldValidate: true, shouldDirty: true });
          setLocationInputs((prev) => ({ ...prev, [targetIdx]: finalLocId }));
        } else {
          const emptyExtraIdx = currentExtras.findIndex((loc) => !loc || !loc.trim());
          if (emptyExtraIdx !== -1) {
            currentExtras[emptyExtraIdx] = finalLocId;
            setValue(`lines.${targetIdx}.extra_locations` as any, currentExtras, { shouldValidate: true, shouldDirty: true });
          } else if (primaryLoc.toUpperCase() !== finalLocId.toUpperCase() && !currentExtras.some((e) => e.toUpperCase() === finalLocId.toUpperCase())) {
            const updatedExtras = [...currentExtras, finalLocId];
            const updatedQtys = [...currentQtys, 1];
            setValue(`lines.${targetIdx}.extra_locations` as any, updatedExtras, { shouldValidate: true, shouldDirty: true });
            setValue(`lines.${targetIdx}.extra_qtys` as any, updatedQtys, { shouldValidate: true, shouldDirty: true });
            const pQty = typeof (targetLine as any).primary_qty === "number" ? (targetLine as any).primary_qty : (Number(targetLine.qty) || 0);
            setValue(`lines.${targetIdx}.primary_qty` as any, pQty, { shouldValidate: true, shouldDirty: true });
            const sumExtras = updatedQtys.reduce((acc, curr) => acc + (Number(curr) || 1), 0);
            setValue(`lines.${targetIdx}.qty`, pQty + sumExtras, { shouldValidate: true, shouldDirty: true });
          } else {
            setValue(`lines.${targetIdx}.location_id`, finalLocId, { shouldValidate: true, shouldDirty: true });
            setLocationInputs((prev) => ({ ...prev, [targetIdx]: finalLocId }));
          }
        }

        const lineProduct = products?.find((p) => p.product_id === currentLines[targetIdx].product_id || p.sku === currentLines[targetIdx].product_id);
        const prodName = lineProduct ? lineProduct.product_name : currentLines[targetIdx].product_id;

        reportFeedback({
          type: "success",
          title: "บันทึกตำแหน่งแล้ว",
          message: `[${finalLocId}] ${shortName(prodName)}`,
        });
        setBarcodeInput("");
        isProcessingRef.current = false;
        return;
      }
    }

    // Step 3: Neither Product nor Location
    reportFeedback({
      type: "error",
      title: "ไม่พบในระบบ",
      message: `"${code}" ไม่ตรงกับสินค้า/ตำแหน่ง — ต้องตรงทุกหลัก`,
    });
    setBarcodeInput("");
    setTimeout(() => {
      setScanFeedback(null);
    }, 4000);

    isProcessingRef.current = false;
  }, [locations, products, activeWhId, watchLines, confirmedLines, activePlan, getValues, setValue, addProductPack, setLocations, setProducts, setActiveWhId, setScanFeedback]);

  // Global barcode scanner listener
  const handleScanRef = useRef(handleScanBarcode);
  useEffect(() => {
    handleScanRef.current = handleScanBarcode;
  }, [handleScanBarcode]);

  useEffect(() => {
    let buffer = "";
    let timeoutId: NodeJS.Timeout;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target === barcodeInputRef.current) return;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) return;

      if (e.key === "Enter") {
        if (buffer.trim().length >= 2) {
          e.preventDefault();
          e.stopPropagation();
          handleScanRef.current(buffer.trim());
          buffer = "";
        }
        return;
      }

      if (e.key.length === 1) {
        buffer += e.key;
        clearTimeout(timeoutId);
        timeoutId = setTimeout(() => {
          buffer = "";
        }, 150);
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
      clearTimeout(timeoutId);
    };
  }, []);

  const onSubmit = async (data: ReceiveDocumentInput) => {
    setError("");

    if (!data.lines || data.lines.length === 0) {
      setError("กรุณาสแกนหรือเลือกสินค้าอย่างน้อย 1 รายการก่อนทำการบันทึก");
      return;
    }

    const missingLocIdx: number[] = [];

    const cleanedLines = data.lines.map((l, idx) => {
      // The line's own location is authoritative — index-keyed manual input is only a fallback,
      // and a missing location must block submission instead of guessing a default shelf
      const locToUse = l.location_id?.trim()
        ? l.location_id.trim()
        : (locationInputs[idx]?.trim() ? locationInputs[idx].trim() : "");
      if (!locToUse) missingLocIdx.push(idx + 1);
      const extraLocs = Array.isArray(l.extra_locations) ? l.extra_locations.filter((x: string) => Boolean(x && x.trim())) : [];
      const extraQtys = Array.isArray((l as any).extra_qtys) ? (l as any).extra_qtys : [];
      const primaryQty = typeof (l as any).primary_qty === "number"
        ? (l as any).primary_qty
        : extraLocs.length > 0
        ? Math.max(0, (Number(l.qty) || 0) - extraQtys.reduce((sum: number, q: number) => sum + (Number(q) || 1), 0))
        : Number(l.qty) || 0;

      const allocations = [
        { location_id: locToUse, qty: primaryQty },
        ...extraLocs.map((loc: string, i: number) => ({ location_id: loc, qty: Number(extraQtys[i]) || 1 })),
      ];

      return {
        product_id: l.product_id,
        location_id: locToUse,
        primary_qty: primaryQty,
        extra_locations: extraLocs,
        extra_qtys: extraQtys,
        location_allocations: allocations,
        boxes: Number(l.boxes) || 1,
        qty: Number(l.qty) || 0,
        barcode: l.barcode || "",
      };
    });

    if (missingLocIdx.length > 0) {
      setError(`กรุณาสแกน/เลือกตำแหน่งวางสินค้าให้ครบทุกรายการ (ขาด: รายการที่ ${missingLocIdx.join(", ")})`);
      setConfirmModalOpen(false);
      return;
    }

    try {
      const res = await fetch("/api/movements/receive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...data,
          lines: cleanedLines,
          created_by_name: user?.name || undefined,
          user_name: user?.name || undefined,
          // รับตามแผน — เซิร์ฟเวอร์จะตรวจสมาชิกแผน + อัปเดตความคืบหน้าของแผนให้
          ...(activePlan ? { plan_document_id: activePlan.document_id } : {}),
        }),
      });
      const json = await res.json();
      if (json.success) {
        if (typeof window !== "undefined") {
          localStorage.removeItem(RECEIVE_DRAFT_KEY);
        }
        refreshWarehouseData();
        setSubmitted(true);
        setConfirmModalOpen(false);
      } else {
        setError(json.message || "เกิดข้อผิดพลาดในการบันทึกเอกสารรับสินค้า");
      }
    } catch (err: unknown) {
      // Network failures must show friendly Thai text, never the raw browser message
      const isNetworkError = err instanceof TypeError || (err instanceof Error && /failed to fetch|networkerror|load failed/i.test(err.message));
      setError(
        isNetworkError
          ? "เน็ตขัดข้อง กรุณาตรวจสอบอินเทอร์เน็ตแล้วกดยืนยันอีกครั้ง — รายการเดิมยังอยู่ครบ"
          : "ไม่สามารถเชื่อมต่อระบบได้ กรุณาลองใหม่อีกครั้ง"
      );
    }
  };

  const resetForm = () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(RECEIVE_DRAFT_KEY);
    }
    refreshWarehouseData();
    setSubmitted(false);
    setStep(1);
    setActivePlan(null);
    setRestoredInfo(null);
    reset({
      warehouse_id: activeWhId,
      document_date: new Date().toISOString().slice(0, 10),
      idempotency_key: uuidv4(),
      lines: [] as unknown as ReceiveDocumentInput["lines"],
    });
    setConfirmedLines({});
    setLocationInputs({});
    setLastScannedId(null);
  };

  // เริ่มเซสชัน "รับตามแผน" — ล้างรายการ/draft เดิมเพื่อไม่ให้ปนกับการรับแบบไม่มีแผน
  const startPlanReceive = (plan: ReceivingPlanView) => {
    if (normalizeWhId(plan.warehouse_id) !== normalizeWhId(activeWhId)) {
      setActiveWhId?.(plan.warehouse_id);
    }
    if (typeof window !== "undefined") {
      localStorage.removeItem(RECEIVE_DRAFT_KEY);
    }
    setActivePlan(plan);
    setSubmitted(false);
    setError("");
    setStep(1);
    setRestoredInfo(null);
    setValue("lines", [] as unknown as ReceiveDocumentInput["lines"]);
    setValue("reference_no", "");
    setValue("idempotency_key", uuidv4());
    setConfirmedLines({});
    setLocationInputs({});
    setLastScannedId(null);
  };

  const exitPlanMode = () => {
    setActivePlan(null);
    setRestoredInfo(null);
    setValue("lines", [] as unknown as ReceiveDocumentInput["lines"]);
    setValue("reference_no", "");
    setValue("idempotency_key", uuidv4());
    setConfirmedLines({});
    setLocationInputs({});
    setLastScannedId(null);
  };

  const handleProductSelect = (product: Product) => {
    const pid = product.product_id || product.sku;

    // โหมดรับตามแผน — เลือกได้เฉพาะสินค้าในแผนเช่นเดียวกับการสแกน
    if (activePlan && !findPlanLineInPlan(activePlan, product)) {
      setScanFeedback({
        type: "error",
        title: "สินค้าไม่อยู่ในแผนรับสินค้า",
        message: `[${product.sku}] ${shortName(product.product_name)} ไม่ได้อยู่ในแผน ${activePlan.document_no} — หากของจริงมาเกินแผนกรุณาแจ้งแอดมินปรับแผนก่อน`,
      });
      setSearchOpen(false);
      setSearchQuery("");
      setTimeout(() => setScanFeedback(null), 5000);
      return;
    }

    const feedback = addProductPack(product);
    setScanFeedback({
      type: "success",
      title: feedback,
      message: `[${product.sku}] ${shortName(product.product_name)}`,
    });

    setLastScannedId(pid);
    setSearchOpen(false);
    setSearchQuery("");
    setTimeout(() => {
      setScanFeedback(null);
    }, 4000);
  };

  return {
    step,
    setStep,
    form,
    register,
    handleSubmit,
    watch,
    setValue,
    errors,
    isSubmitting,
    fields,
    insert,
    remove: removeLine,
    watchLines,
    submitted,
    error,
    setError,
    barcodeInput,
    setBarcodeInput,
    barcodeInputRef,
    scanFeedback,
    setScanFeedback,
    lastScannedId,
    locationInputs,
    setLocationInputs,
    confirmedLines,
    toggleConfirmLine,
    handleAddLocationForProduct,
    handleScanLocationForLine,
    handleScanBarcode,
    searchOpen,
    setSearchOpen,
    searchQuery,
    setSearchQuery,
    confirmModalOpen,
    setConfirmModalOpen,
    isCameraOpen,
    setIsCameraOpen,
    onSubmit,
    resetForm,
    handleProductSelect,
    activePlan,
    setActivePlan,
    startPlanReceive,
    exitPlanMode,
    restoredInfo,
  };
}

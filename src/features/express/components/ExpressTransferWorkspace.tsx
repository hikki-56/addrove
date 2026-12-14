"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { useEscapeKey } from "@/hooks/use-escape-key";
import { usePollingWhenVisible } from "@/hooks/use-visibility-polling";
import { isSameJson } from "@/lib/json-equal";
import { useRouter } from "next/navigation";
import { useTabAuth } from "@/context/TabAuthContext";
import { useMenuVisibility } from "@/context/MenuVisibilityContext";
import { safeNavigate } from "@/client/safe-navigate";
import BarcodeSvg from "@/components/ui/BarcodeSvg";
import ScrollSelect from "@/components/ui/ScrollSelect";
import { to8DigitBarcode } from "@/lib/barcode-utils";
import { getWarehouseName, getWarehouseDisplayName, normalizeWarehouseId, detectWarehouseFromLocation } from "@/lib/warehouse-utils";
import type { MovementWithDetails, Product } from "@/types/models";
import { getTransferNotifications, parseTransferMetadata } from "@/lib/transfer-notification-utils";
import {
  getAllTaggedExpressItems,
  tagExpressItem,
  untagExpressItem,
  batchTagExpressItems,
  batchUntagExpressItems,
  updateExpressItemStatus,
  batchUpdateExpressItemStatus,
  updateExpressItemWarehouse,
  clearImportedExpressItems,
  type TaggedExpressItem,
  type ExpressSyncStatus,
} from "@/client/express-tag-utils";
import { expressItemKey } from "@/lib/express-status-utils";

export interface DisplayFields {
  barcode: boolean;
  productName: boolean;
  warehouse: boolean;
  quantity: boolean;
  sku: boolean;
  location: boolean;
  docNo: boolean;
}

const DEFAULT_DISPLAY_FIELDS: DisplayFields = {
  barcode: true,
  productName: true,
  warehouse: true,
  quantity: true,
  sku: false,
  location: false,
  docNo: false,
};

const WAREHOUSE_SELECT_OPTIONS = [
  { id: "wh-01", name: "โกดัง1", label: "โกดัง 1" },
  { id: "wh-02", name: "โกดัง2", label: "โกดัง 2" },
  { id: "wh-03", name: "โกดัง3", label: "โกดัง 3" },
  { id: "wh-04", name: "โกดัง4", label: "โกดัง 4" },
  { id: "wh-05", name: "โกดัง5", label: "โกดัง 5" },
  { id: "wh-06", name: "สำนักงานใหญ่", label: "สำนักงานใหญ่" },
];

type TagFilterType = "ALL" | "TAGGED_ONLY" | "PENDING" | "IMPORTED" | "UNTAGGED";

export default function ExpressTransferWorkspace() {
  const router = useRouter();
  const { user, status } = useTabAuth();
  const { menu_hrefs, loaded: menusLoaded } = useMenuVisibility();
  // ไม่ใช่แอดมิน: เข้าได้เมื่อ ty ให้เมนูนี้ในตั้งค่าเมนูผู้ใช้ (API ตรวจสิทธิ์ซ้ำฝั่งเซิร์ฟเวอร์)
  const menuGranted = !!menu_hrefs?.includes("/express-import/transfer");

  useEffect(() => {
    if (status !== "loading" && user && user.role !== "ADMIN" && menusLoaded && !menuGranted) {
      safeNavigate(router, "/dashboard", "replace");
    }
  }, [status, user, router, menusLoaded, menuGranted]);

  const [movements, setMovements] = useState<MovementWithDetails[]>([]);
  const [catalogProducts, setCatalogProducts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDocNo, setSelectedDocNo] = useState<string>("ALL");
  const [selectedWarehouse, setSelectedWarehouse] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [selectedDay, setSelectedDay] = useState<string>("ALL");
  const [selectedMonth, setSelectedMonth] = useState<string>("ALL");
  const [selectedYear, setSelectedYear] = useState<string>("ALL");
  const [tagFilter, setTagFilter] = useState<TagFilterType>("ALL");
  const [copySuccess, setCopySuccess] = useState<string | null>(null);
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
  const [copiedItemSku, setCopiedItemSku] = useState<string | null>(null);
  const [displayFields, setDisplayFields] = useState<DisplayFields>(DEFAULT_DISPLAY_FIELDS);

  // Tagging State
  const [taggedItemsMap, setTaggedItemsMap] = useState<Map<string, TaggedExpressItem>>(new Map());
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [customTagInput, setCustomTagInput] = useState<string>("ย้ายสินค้ารอนำเข้า Express");
  const [showTagModal, setShowTagModal] = useState<boolean>(false);

  useEscapeKey(showTagModal, () => setShowTagModal(false));

  // Sync tagged items from localStorage
  const refreshTaggedMap = useCallback(() => {
    const tagged = getAllTaggedExpressItems("TRANSFER");
    const map = new Map<string, TaggedExpressItem>();
    tagged.forEach((t) => map.set(t.id, t));
    setTaggedItemsMap(map);
  }, []);

  useEffect(() => {
    refreshTaggedMap();
    window.addEventListener("stockify-express-tags-updated", refreshTaggedMap);
    window.addEventListener("storage", refreshTaggedMap);
    return () => {
      window.removeEventListener("stockify-express-tags-updated", refreshTaggedMap);
      window.removeEventListener("storage", refreshTaggedMap);
    };
  }, [refreshTaggedMap]);

  // Helper to extract 2-digit Express warehouse code (e.g. "01", "02", "03")
  const toExpressWhCode = (whNameOrCode: string): string => {
    if (!whNameOrCode) return "01";
    const norm = normalizeWarehouseId(whNameOrCode);
    const match = norm.match(/\d+/);
    if (match) return match[0].padStart(2, "0");
    const rawMatch = whNameOrCode.match(/\d+/);
    if (rawMatch) return rawMatch[0].padStart(2, "0");
    return "01";
  };

  const fetchMovements = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    try {
      const [expTrfRes, prodRes, statusRes] = await Promise.all([
        fetch(`/api/express-import/transfer`, { cache: "no-store" }).catch(() => null),
        fetch(`/api/products?limit=5000`, { cache: "no-store" }).catch(() => null),
        fetch(`/api/express-import/status?type=TRANSFER`, { cache: "no-store" }).catch(() => null),
      ]);

      const expTrfJson = expTrfRes ? await expTrfRes.json().catch(() => null) : null;
      const prodJson = prodRes ? await prodRes.json().catch(() => null) : null;
      const statusJson = statusRes ? await statusRes.json().catch(() => null) : null;

      const prods: any[] = Array.isArray(prodJson?.data)
        ? prodJson.data
        : Array.isArray(prodJson?.data?.data)
        ? prodJson.data.data
        : [];
      // คง state เดิมเมื่อข้อมูล catalog ไม่เปลี่ยน เพื่อไม่ให้ polling ทั้งหน้า re-render ทุก 8 วิ
      setCatalogProducts((prev) => (isSameJson(prev, prods) ? prev : prods));

      if (expTrfJson && expTrfJson.success && Array.isArray(expTrfJson.data)) {
        const incoming = expTrfJson.data.filter((item: any) => {
          const docNo = String(item.document_no || "").trim();
          const sku = String(item.sku || "").trim();
          const date = String(item.created_at || "").trim();
          const name = String(item.product_name || "").trim();
          return !(
            docNo === "เลขที่เอกสาร" ||
            date === "วันที่เอกสาร" ||
            sku.startsWith("คอลัมน์") ||
            sku === "รหัสสินค้า" ||
            name === "ชื่อแท็ก"
          );
        });
        // คง state เดิมเมื่อรายการไม่เปลี่ยน (ลด re-render ตอน polling)
        setMovements((prev) => (isSameJson(prev, incoming) ? prev : incoming));

        // If server returned express statuses, synchronize into tagged map
        if (statusJson?.success && statusJson?.data) {
          const serverStatusMap: Record<string, { status: ExpressSyncStatus; type: string }> = statusJson.data;
          const currentTagged = getAllTaggedExpressItems("TRANSFER");
          const localMap = new Map<string, TaggedExpressItem>(currentTagged.map((i) => [i.id, i]));
          const toUpdate: Array<Omit<TaggedExpressItem, "tagged_at" | "status"> & { status?: ExpressSyncStatus }> = [];

          incoming.forEach((item: any) => {
            const docKey = (item.document_no || "").trim().toLowerCase();
            const docIdKey = (item.document_id || "").trim().toLowerCase();
            // สถานะระดับ "รายการ" (คีย์ docno|sku) มาก่อนระดับเอกสาร —
            // กด "นำเข้าแล้ว" 1 รายการต้องไม่พารายการอื่นในเอกสารเดียวกัน
            const perItemKey = expressItemKey(item.document_no, item.sku);
            const rawItemKey = expressItemKey(item.raw_document_no, item.sku);
            const srv =
              serverStatusMap[perItemKey] ||
              serverStatusMap[rawItemKey] ||
              (docKey ? serverStatusMap[docKey] : undefined) ||
              (docIdKey ? serverStatusMap[docIdKey] : undefined);
            const docExpressStatus: ExpressSyncStatus = srv?.status || (item.status as ExpressSyncStatus) || "PENDING";

            const uniqueId = item.id || `trf_${item.movement_id || item.document_id || item.document_no}_${item.sku}`;
            const existing = localMap.get(uniqueId);
            if (!existing || existing.status !== docExpressStatus) {
                toUpdate.push({
                  id: uniqueId,
                  type: "TRANSFER",
                  tag: existing?.tag || "ย้ายสินค้ารอนำเข้า Express",
                  sku: item.sku,
                  barcode: item.barcode,
                  product_name: item.product_name,
                  warehouse: item.from_warehouse_name || item.warehouse_name || "โกดัง1",
                  warehouse_code: toExpressWhCode(item.from_warehouse_name || item.warehouse_name),
                  quantity: Math.abs(Number(item.quantity) || 1),
                  document_no: item.document_no,
                  document_date: item.created_at,
                  location: item.location || "-",
                  status: docExpressStatus,
                });
              }
            });

          if (toUpdate.length > 0) {
            batchTagExpressItems(toUpdate);
          }
        }
      } else {
        // Fallback: fetch from /api/movements and /api/movements/transfer
        const params = new URLSearchParams({ page: "1", limit: "2000" });
        if (dateFrom) params.set("date_from", dateFrom);
        if (dateTo) params.set("date_to", dateTo);

        const [movRes, trfRes] = await Promise.all([
          fetch(`/api/movements?${params.toString()}`, { cache: "no-store" }).catch(() => null),
          fetch(`/api/movements/transfer`, { cache: "no-store" }).catch(() => null),
        ]);

        const movJson = movRes ? await movRes.json().catch(() => null) : null;
        const trfJson = trfRes ? await trfRes.json().catch(() => null) : null;

        const localNotifications = getTransferNotifications();
        const notifMap = new Map<string, any>();
        localNotifications.forEach((n) => {
          if (n.doc_no) notifMap.set(n.doc_no.trim().toLowerCase(), n);
          if (n.id) notifMap.set(n.id.trim().toLowerCase(), n);
        });

        const trfDocMap = new Map<string, {
          from_warehouse_name: string;
          from_warehouse_id: string;
          to_warehouse_name: string;
          to_warehouse_id: string;
          to_location_id?: string;
          from_location_id?: string;
          note?: string;
        }>();

        if (trfJson && trfJson.success && Array.isArray(trfJson.data)) {
          trfJson.data.forEach((t: any) => {
            const meta = parseTransferMetadata(t.note);
            const docNo = (t.document_no || t.doc_no || meta.doc_no || "").trim().toLowerCase();
            const docId = (t.document_id || t.id || "").trim().toLowerCase();
            const notif = (docNo && notifMap.get(docNo)) || (docId && notifMap.get(docId));

            const toLoc =
              meta.to_location_id ||
              meta.to_location ||
              meta.completed_location_id ||
              t.to_location_id ||
              notif?.to_location_id ||
              "";

            const fromLoc =
              meta.from_location_id ||
              meta.from_location ||
              meta.source_allocations?.[0]?.location_id ||
              t.from_location_id ||
              notif?.from_location_id ||
              "";

            const fromWhId = normalizeWarehouseId(meta.from_warehouse_id || notif?.from_warehouse_id || (fromLoc ? detectWarehouseFromLocation(fromLoc) : null) || t.from_warehouse_id || "wh-01");
            const toWhId = normalizeWarehouseId(meta.to_warehouse_id || notif?.to_warehouse_id || (toLoc ? detectWarehouseFromLocation(toLoc) : null) || t.to_warehouse_id || (fromWhId === "wh-01" ? "wh-02" : "wh-01"));

            const info = {
              from_warehouse_name: getWarehouseName(fromWhId),
              from_warehouse_id: fromWhId,
              to_warehouse_name: getWarehouseName(toWhId),
              to_warehouse_id: toWhId,
              to_location_id: toLoc,
              from_location_id: fromLoc,
              note: t.note,
            };
            if (docNo) trfDocMap.set(docNo, info);
            if (docId) trfDocMap.set(docId, info);
          });
        }

        if (movJson?.success && Array.isArray(movJson.data?.data)) {
          const seen = new Set<string>();
          const transferMovements: any[] = [];

          movJson.data.data
            .filter(
              (m: MovementWithDetails) =>
                m.movement_type === "TRANSFER_OUT" ||
                m.movement_type === "TRANSFER_IN" ||
                (m.document_type as any) === "TRANSFER"
            )
            .forEach((m: MovementWithDetails) => {
              const docNo = m.document_no || m.document_id || "";
              const docKey = docNo.trim().toLowerCase();
              const itemKey = `${m.movement_id || (m as any).id || docNo}_${m.product_id || (m as any).sku}_${m.movement_type}`;
              if (seen.has(itemKey)) return;
              seen.add(itemKey);

              const trfInfo = docKey ? trfDocMap.get(docKey) : undefined;
              const notif = docKey ? notifMap.get(docKey) : undefined;
              const toLoc = (m as any).to_location_id || trfInfo?.to_location_id || notif?.to_location_id || "";
              const fromLoc = (m as any).from_location_id || trfInfo?.from_location_id || notif?.from_location_id || "";

              const fromWhId = trfInfo?.from_warehouse_id || notif?.from_warehouse_id || normalizeWarehouseId(m.warehouse_id || m.warehouse_name || "wh-01");
              const toWhId = trfInfo?.to_warehouse_id || notif?.to_warehouse_id || (fromWhId === "wh-01" ? "wh-02" : "wh-01");

              transferMovements.push({
                ...m,
                from_warehouse_name: getWarehouseName(fromWhId),
                from_warehouse_id: fromWhId,
                to_warehouse_name: getWarehouseName(toWhId),
                to_warehouse_id: toWhId,
                to_location_id: toLoc,
                from_location_id: fromLoc,
                location: toLoc || (m as any).location_id || "-",
                quantity: Math.abs(Number(m.qty_change) || 1),
              });
            });

          setMovements((prev) => (isSameJson(prev, transferMovements) ? prev : transferMovements));
        }
      }
    } catch (e) {
      console.error("Failed to fetch transfer movements for Express:", e);
    } finally {
      if (!isSilent) setLoading(false);
    }
  }, [dateFrom, dateTo, refreshTaggedMap]);

  // hook ส่ง initial=true เฉพาะครั้งแรก — ครั้งแรกโชว์ loading, รอบ polling ต้อง refresh เงียบ ๆ
  // wrapper ต้อง memoize เพราะ hook ใช้ callback เป็น dependency ของ effect
  const pollingFetch = useCallback((initial?: boolean) => {
    void fetchMovements(!initial);
  }, [fetchMovements]);
  usePollingWhenVisible(pollingFetch, 8000);

  // Helper to extract shelf/location code from text, e.g. "05850 #AD-02 ก็อกบอลก/ล สีชมพู" -> "AD-02"
  const extractShelfFromText = (text: string | undefined | null): string => {
    if (!text) return "";
    const str = String(text).trim();
    // 1. Explicit hash tag like #AD-02, #ADS-05, #HC40, #B-12, #A01
    const hashMatch = str.match(/#\s*([A-Za-z0-9\-_/]+)/);
    if (hashMatch && hashMatch[1]) {
      const loc = hashMatch[1].trim();
      if (loc && loc !== "-" && !/^loc-?(a0?1|b0?1)?$/i.test(loc) && loc !== "A1") {
        return loc;
      }
    }
    // 2. Bracketed shelf code e.g. [AD-02], (AD-02)
    const bracketMatch = str.match(/[\(\[\{]([A-Za-z0-9\-_/]+)[\)\]\}]/);
    if (bracketMatch && bracketMatch[1]) {
      const loc = bracketMatch[1].trim();
      if (loc && loc !== "-" && !/^loc-?(a0?1|b0?1)?$/i.test(loc) && loc !== "A1" && loc.length >= 2 && loc.length <= 15) {
        return loc;
      }
    }
    return "";
  };

  // Flatten & transform movement items
  const allItems = useMemo(() => {
    const list: Array<{
      id: string;
      movement_id: string;
      document_id: string;
      document_no: string;
      warehouse_name: string;
      warehouse_id: string;
      from_warehouse_name?: string;
      from_warehouse_id?: string;
      to_warehouse_name?: string;
      to_warehouse_id?: string;
      created_at: string;
      created_by_name: string;
      sku: string;
      product_name: string;
      quantity: number;
      location: string;
      barcode: string;
      movement_type: string;
    }> = [];

    // Multi-index catalog products for thorough matching
    const prodBySku = new Map<string, Product>();
    const prodByCleanSku = new Map<string, Product>();
    const prodById = new Map<string, Product>();
    const prodByBarcode = new Map<string, Product>();
    const prodByNameClean = new Map<string, Product>();
    const prodByLeadingNumber = new Map<string, Product>();

    catalogProducts.forEach((p) => {
      if (!p) return;
      const pSku = (p.sku || "").trim().toLowerCase();
      const pCleanSku = (p.sku || "").replace(/[\s\-_#]/g, "").toLowerCase();
      const pId = (p.product_id || "").trim().toLowerCase();
      const pCleanId = (p.product_id || "").replace(/^prod-/, "").toLowerCase();
      const pBcode = (p.barcode || "").trim().toLowerCase();
      const pCleanName = (p.product_name || "").replace(/[\s\-_#]/g, "").toLowerCase();

      if (pSku) prodBySku.set(pSku, p);
      if (pCleanSku) prodByCleanSku.set(pCleanSku, p);
      if (pId) prodById.set(pId, p);
      if (pCleanId) prodById.set(pCleanId, p);
      if (pBcode && pBcode !== "-") prodByBarcode.set(pBcode, p);
      if (pCleanName) prodByNameClean.set(pCleanName, p);

      const numMatch = (p.product_name || "").match(/^(\d{3,18})/) || (p.sku || "").match(/^(\d{3,18})/);
      if (numMatch) {
        prodByLeadingNumber.set(numMatch[1], p);
      }
    });

    const findMatchedProduct = (sku: string, barcode: string, prodName: string, id?: string): Product | undefined => {
      const cleanSku = (sku || "").toLowerCase().trim();
      const strippedSku = cleanSku.replace(/[\s\-_#]/g, "");
      const cleanBcode = (barcode || "").toLowerCase().trim();
      const cleanName = (prodName || "").replace(/[\s\-_#]/g, "").toLowerCase();
      const cleanId = (id || "").toLowerCase().trim();

      if (cleanSku && prodBySku.has(cleanSku)) return prodBySku.get(cleanSku);
      if (strippedSku && prodByCleanSku.has(strippedSku)) return prodByCleanSku.get(strippedSku);
      if (cleanBcode && prodByBarcode.has(cleanBcode)) return prodByBarcode.get(cleanBcode);
      if (cleanId && prodById.has(cleanId)) return prodById.get(cleanId);
      if (cleanName && prodByNameClean.has(cleanName)) return prodByNameClean.get(cleanName);

      const numMatch = (prodName || "").match(/^(\d{3,18})/) || (sku || "").match(/^(\d{3,18})/);
      if (numMatch && prodByLeadingNumber.has(numMatch[1])) {
        return prodByLeadingNumber.get(numMatch[1]);
      }
      return undefined;
    };

    movements.forEach((m: any, idx) => {
      const docNo = String(m.document_no || "").trim();
      const rawSkuVal = String(m.sku || "").trim();
      const date = String(m.created_at || "").trim();
      const name = String(m.product_name || "").trim();
      if (
        docNo === "เลขที่เอกสาร" ||
        date === "วันที่เอกสาร" ||
        rawSkuVal.startsWith("คอลัมน์") ||
        rawSkuVal === "รหัสสินค้า" ||
        name === "ชื่อแท็ก"
      ) {
        return;
      }

      if (selectedDocNo !== "ALL" && m.document_no !== selectedDocNo) return;

      const rawBarcode = m.barcode || "";
      const sku = m.sku || "";
      const prodName = m.product_name || "";
      const barcode =
        rawBarcode && rawBarcode !== "-" && rawBarcode !== "null" && !rawBarcode.toLowerCase().startsWith("trf")
          ? rawBarcode
          : (sku && sku !== "-" && sku !== "trf-item" && !sku.toLowerCase().startsWith("trf") ? sku : "");

      const finalBarcode = barcode || to8DigitBarcode(rawBarcode, sku, prodName) || (prodName.match(/^(\d{3,18})/) ? (prodName.match(/^(\d{3,18})/)?.[1]?.length ?? 0 >= 7 ? prodName.match(/^(\d{3,18})/)![1] : "9000" + prodName.match(/^(\d{3,18})/)![1].padStart(4, "0")) : "");

      // 1. Destination Scanned Location (รหัสตำแหน่งที่สแกนตอนปลายทาง)
      let realLocation = (m.location && m.location !== "-" && m.location !== "A1") ? m.location : "";
      const destScannedLoc = (
        (m as any).to_location_id ||
        (m as any).to_location ||
        (m as any).completed_location_id ||
        ""
      ).trim();

      if (destScannedLoc && !/^loc-?(a0?1|b0?1)?$/i.test(destScannedLoc) && destScannedLoc !== "A1" && destScannedLoc !== "A01" && destScannedLoc !== "-" && destScannedLoc !== "ตำแหน่งเริ่มต้น") {
        realLocation = destScannedLoc.replace(/^loc-/, "");
      }

      // 2. Direct location on movement record if not dummy
      if (!realLocation) {
        const rawLoc = (m.location_code || m.location_id || m.location || "").trim();
        const isDummy = !rawLoc || /^loc-?(a0?1|b0?1)?$/i.test(rawLoc) || rawLoc === "A1" || rawLoc === "A01" || rawLoc === "-" || rawLoc === "ตำแหน่งเริ่มต้น";
        if (!isDummy) {
          realLocation = rawLoc.replace(/^loc-/, "");
        }
      }

      // 3. Fallback: extract shelf tag #SHELF from product name, SKU, or note
      if (!realLocation) {
        realLocation =
          extractShelfFromText(prodName) ||
          extractShelfFromText(m.product_name) ||
          extractShelfFromText(sku) ||
          extractShelfFromText(m.note);
      }

      // 4. From Matched Product in catalog (Destination warehouse first, then Source)
      const matchedProd = findMatchedProduct(sku, finalBarcode, prodName, m.product_id);
      if (!realLocation && matchedProd) {
        const destWhId = normalizeWarehouseId((m as any).to_warehouse_id || (m as any).to_warehouse_name);
        const srcWhId = normalizeWarehouseId(m.warehouse_id || m.from_warehouse_name || m.warehouse_name);
        
        if (Array.isArray(matchedProd.locations_breakdown)) {
          // Destination warehouse location
          const destLoc = matchedProd.locations_breakdown.find(
            (l: any) =>
              normalizeWarehouseId(l.warehouse_id) === destWhId &&
              l.location &&
              l.location !== "-" &&
              !/^loc-?(a0?1|b0?1)?$/i.test(l.location) &&
              l.location !== "A1"
          );
          if (destLoc?.location) realLocation = destLoc.location.replace(/^loc-/, "");

          // Source warehouse location
          if (!realLocation) {
            const srcLoc = matchedProd.locations_breakdown.find(
              (l: any) =>
                normalizeWarehouseId(l.warehouse_id) === srcWhId &&
                l.location &&
                l.location !== "-" &&
                !/^loc-?(a0?1|b0?1)?$/i.test(l.location) &&
                l.location !== "A1"
            );
            if (srcLoc?.location) realLocation = srcLoc.location.replace(/^loc-/, "");
          }

          // Fallback any warehouse location
          if (!realLocation) {
            const anyLoc = matchedProd.locations_breakdown.find(
              (l: any) =>
                l.location &&
                l.location !== "-" &&
                !/^loc-?(a0?1|b0?1)?$/i.test(l.location) &&
                l.location !== "A1"
            );
            if (anyLoc?.location) realLocation = anyLoc.location.replace(/^loc-/, "");
          }
        }

        // Matched product's main location field
        if (!realLocation && matchedProd.location && matchedProd.location !== "-" && matchedProd.location !== "A1" && matchedProd.location !== "loc-A1") {
          realLocation = matchedProd.location.replace(/^loc-/, "");
        }
      }

      // 5. Final fallback
      if (!realLocation) {
        realLocation =
          extractShelfFromText(prodName) ||
          extractShelfFromText(m.product_name) ||
          extractShelfFromText(sku) ||
          extractShelfFromText(m.note) ||
          "-";
      }

      const uniqueId = m.id || `trf_${m.movement_id || m.document_id || idx}_${sku || idx}`;
      const docNoKey = (m.document_no || "").trim().toLowerCase();

      // Cleanly resolve source & destination warehouses
      let fromWhName = m.from_warehouse_name || m.warehouse_name || "โกดัง1";
      let toWhName = m.to_warehouse_name || "";

      // Check if user explicitly selected/saved warehouse override in taggedItemsMap
      const tagged =
        taggedItemsMap.get(uniqueId) ||
        (docNoKey ? Array.from(taggedItemsMap.values()).find((t) => t.document_no?.toLowerCase() === docNoKey) : undefined);

      if (tagged?.from_warehouse) {
        fromWhName = tagged.from_warehouse;
      }
      if (tagged?.to_warehouse) {
        toWhName = tagged.to_warehouse;
      }

      let fromWhId = normalizeWarehouseId(m.from_warehouse_id || fromWhName);
      let toWhId = toWhName ? normalizeWarehouseId(m.to_warehouse_id || toWhName) : (fromWhId === "wh-01" ? "wh-02" : "wh-01");

      // --- Override: TRF-20260825-000067 ปลายทาง = สำนักงานใหญ่ ---
      if ((m.document_no || "").trim() === "TRF-20260825-000067") {
        fromWhId = "wh-01";
        toWhId = "wh-06";
      }

      if (!toWhName) {
        toWhName = getWarehouseName(toWhId);
      }
      fromWhName = getWarehouseName(fromWhId);

      const qty = Math.abs(Number(m.quantity || m.qty_change) || 1);

      list.push({
        id: uniqueId,
        movement_id: m.movement_id || `mov-${m.document_id || idx}`,
        document_id: m.document_id || m.document_no,
        document_no: m.document_no || "TRF",
        warehouse_name: fromWhName,
        warehouse_id: fromWhId,
        from_warehouse_name: fromWhName,
        from_warehouse_id: fromWhId,
        to_warehouse_name: toWhName,
        to_warehouse_id: toWhId,
        created_at: m.created_at ? m.created_at.slice(0, 10) : "-",
        created_by_name: m.created_by_name || "ผู้ใช้งาน",
        sku: sku || finalBarcode,
        product_name: prodName || sku || "สินค้า",
        quantity: qty,
        location: realLocation,
        barcode: finalBarcode || rawBarcode || sku,
        movement_type: m.movement_type || "TRANSFER",
      });
    });

    return list;
  }, [movements, selectedDocNo, catalogProducts, taggedItemsMap]);

  // Available distinct years from dataset
  // Helper to parse date into { year, month, day }
  const parseDateParts = (raw: string | undefined | null) => {
    if (!raw || raw === "-") return null;
    const clean = (raw.includes("T") ? raw.split("T")[0] : raw.split(" ")[0]).trim();
    if (clean.includes("-")) {
      const parts = clean.split("-");
      if (parts.length === 3) {
        if (parts[0].length === 4) {
          return {
            year: parts[0],
            month: parts[1].padStart(2, "0"),
            day: parts[2].padStart(2, "0"),
          };
        } else if (parts[2].length === 4) {
          return {
            year: parts[2],
            month: parts[1].padStart(2, "0"),
            day: parts[0].padStart(2, "0"),
          };
        }
      }
    } else if (clean.includes("/")) {
      const parts = clean.split("/");
      if (parts.length === 3) {
        if (parts[2].length === 4) {
          return {
            year: parts[2],
            month: parts[1].padStart(2, "0"),
            day: parts[0].padStart(2, "0"),
          };
        } else if (parts[0].length === 4) {
          return {
            year: parts[0],
            month: parts[1].padStart(2, "0"),
            day: parts[2].padStart(2, "0"),
          };
        }
      }
    }
    return null;
  };

  // Available distinct years from dataset
  const availableYears = useMemo(() => {
    const set = new Set<string>();
    const currentYear = String(new Date().getFullYear());
    set.add(currentYear);
    set.add(String(new Date().getFullYear() - 1));
    allItems.forEach((item) => {
      const parts = parseDateParts(item.created_at);
      if (parts && /^\d{4}$/.test(parts.year)) {
        set.add(parts.year);
      }
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [allItems]);

  const setDateToToday = () => {
    const now = new Date();
    setSelectedYear(String(now.getFullYear()));
    setSelectedMonth(String(now.getMonth() + 1).padStart(2, "0"));
    setSelectedDay(String(now.getDate()).padStart(2, "0"));
  };

  const availableWarehouses = useMemo(() => {
    const set = new Set<string>();
    allItems.forEach((m) => {
      if (m.from_warehouse_name) set.add(getWarehouseDisplayName(m.from_warehouse_name));
      if (m.to_warehouse_name) set.add(getWarehouseDisplayName(m.to_warehouse_name));
    });
    return Array.from(set).filter((w) => w && w !== "-");
  }, [allItems]);

  const resetDateFilter = () => {
    setSelectedYear("ALL");
    setSelectedMonth("ALL");
    setSelectedDay("ALL");
  };

  const warehouseOptions = useMemo(() => [
    { value: "ALL", label: `ทุกคลังสินค้า (${availableWarehouses.length})` },
    ...availableWarehouses.map((wh) => ({
      value: wh,
      label: `โกดัง: ${getWarehouseDisplayName(wh)}`,
    })),
  ], [availableWarehouses]);

  const dayOptions = useMemo(() => [
    { value: "ALL", label: "ทุกวัน" },
    ...Array.from({ length: 31 }, (_, i) => {
      const d = String(i + 1).padStart(2, "0");
      return { value: d, label: `วันที่ ${parseInt(d, 10)}` };
    }),
  ], []);

  const monthOptions = useMemo(() => [
    { value: "ALL", label: "ทุกเดือน" },
    { value: "01", label: "ม.ค. (01)" },
    { value: "02", label: "ก.พ. (02)" },
    { value: "03", label: "มี.ค. (03)" },
    { value: "04", label: "เม.ย. (04)" },
    { value: "05", label: "พ.ค. (05)" },
    { value: "06", label: "มิ.ย. (06)" },
    { value: "07", label: "ก.ค. (07)" },
    { value: "08", label: "ส.ค. (08)" },
    { value: "09", label: "ก.ย. (09)" },
    { value: "10", label: "ต.ค. (10)" },
    { value: "11", label: "พ.ย. (11)" },
    { value: "12", label: "ธ.ค. (12)" },
  ], []);

  const yearOptions = useMemo(() => [
    { value: "ALL", label: "ทุกปี" },
    ...availableYears.map((yr) => ({ value: yr, label: `ปี ${yr}` })),
  ], [availableYears]);

  // Filter items by search query, Warehouse, Tag filter, & Day/Month/Year date filter
  const filteredItems = useMemo(() => {
    return allItems.filter((item) => {
      // Warehouse filter
      if (selectedWarehouse !== "ALL") {
        const sel = selectedWarehouse.toLowerCase();
        const fromWh = getWarehouseDisplayName(item.from_warehouse_name || item.warehouse_name).toLowerCase();
        const toWh = getWarehouseDisplayName(item.to_warehouse_name).toLowerCase();
        const fromId = normalizeWarehouseId(item.from_warehouse_id || item.warehouse_id);
        const toId = item.to_warehouse_id ? normalizeWarehouseId(item.to_warehouse_id) : "";
        const selId = normalizeWarehouseId(selectedWarehouse);

        const match = fromWh.includes(sel) || toWh.includes(sel) || fromId === selId || toId === selId;
        if (!match) return false;
      }

      // Tag filter check
      const tagged = taggedItemsMap.get(item.id);
      const effectiveStatus: ExpressSyncStatus = tagged?.status || "PENDING";
      const isTagged = true;

      if (tagFilter === "TAGGED_ONLY" && !isTagged) return false;
      if (tagFilter === "PENDING" && effectiveStatus !== "PENDING") return false;
      if (tagFilter === "IMPORTED" && effectiveStatus !== "IMPORTED") return false;
      if (tagFilter === "UNTAGGED" && (tagged || isTagged)) return false;

      // Day / Month / Year date filter check
      if (selectedYear !== "ALL" || selectedMonth !== "ALL" || selectedDay !== "ALL") {
        const parts = parseDateParts(item.created_at);
        if (parts) {
          if (selectedYear !== "ALL" && parts.year !== selectedYear) return false;
          if (selectedMonth !== "ALL" && parts.month !== selectedMonth) return false;
          if (selectedDay !== "ALL" && parts.day !== selectedDay) return false;
        } else {
          return false;
        }
      }

      // Search query check
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        item.sku.toLowerCase().includes(q) ||
        item.product_name.toLowerCase().includes(q) ||
        item.barcode.toLowerCase().includes(q) ||
        item.document_no.toLowerCase().includes(q) ||
        item.warehouse_name.toLowerCase().includes(q) ||
        (item.from_warehouse_name && item.from_warehouse_name.toLowerCase().includes(q)) ||
        (item.to_warehouse_name && item.to_warehouse_name.toLowerCase().includes(q)) ||
        item.location.toLowerCase().includes(q) ||
        (tagged && tagged.tag.toLowerCase().includes(q))
      );
    });
  }, [allItems, searchQuery, selectedWarehouse, tagFilter, taggedItemsMap, selectedDay, selectedMonth, selectedYear]);

  const availableDocNos = useMemo(() => {
    const set = new Set<string>();
    movements.forEach((m) => {
      if (m.document_no) set.add(m.document_no);
    });
    return Array.from(set);
  }, [movements]);

  // Tagging Stats
  const tagStats = useMemo(() => {
    let taggedCount = 0;
    let pendingCount = 0;
    let importedCount = 0;

    const baseItems = allItems.filter((item) => {
      if (selectedYear !== "ALL" || selectedMonth !== "ALL" || selectedDay !== "ALL") {
        const parts = parseDateParts(item.created_at);
        if (parts) {
          if (selectedYear !== "ALL" && parts.year !== selectedYear) return false;
          if (selectedMonth !== "ALL" && parts.month !== selectedMonth) return false;
          if (selectedDay !== "ALL" && parts.day !== selectedDay) return false;
        } else {
          return false;
        }
      }
      return true;
    });

    baseItems.forEach((item) => {
      const t = taggedItemsMap.get(item.id);
      const effectiveStatus: ExpressSyncStatus = t?.status || "PENDING";
      taggedCount++;
      if (effectiveStatus === "PENDING") pendingCount++;
      if (effectiveStatus === "IMPORTED") importedCount++;
    });

    return { total: baseItems.length, taggedCount, pendingCount, importedCount };
  }, [allItems, taggedItemsMap, selectedDay, selectedMonth, selectedYear]);

  // Toggle Single Tag
  const handleToggleTag = (item: (typeof allItems)[0]) => {
    const existing = taggedItemsMap.get(item.id);
    if (existing) {
      untagExpressItem(item.id);
    } else {
      tagExpressItem({
        id: item.id,
        type: "TRANSFER",
        tag: customTagInput || "ย้ายสินค้ารอนำเข้า Express",
        sku: item.sku,
        barcode: item.barcode,
        product_name: item.product_name,
        quantity: item.quantity,
        location: item.location,
        warehouse: item.warehouse_name,
        warehouse_code: toExpressWhCode(item.warehouse_name),
        document_no: item.document_no,
        document_date: item.created_at,
        status: "PENDING",
      });
    }
    refreshTaggedMap();
  };

  // Helper to sync status to Google Sheets and DB in background
  const syncStatusToSheet = async (items: Array<{ document_no: string; sku?: string; status: ExpressSyncStatus; type: "TRANSFER" }>) => {
    try {
      await fetch("/api/express-import/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
    } catch (e) {
      console.warn("[ExpressTransferPage] Background status sync to sheet failed:", e);
    }
  };

  // Update Status
  const handleSetStatus = (item: (typeof allItems)[0], newStatus: ExpressSyncStatus) => {
    const existing = taggedItemsMap.get(item.id);
    if (existing) {
      updateExpressItemStatus(item.id, newStatus);
    } else {
      tagExpressItem({
        id: item.id,
        type: "TRANSFER",
        tag: customTagInput || "ย้ายสินค้ารอนำเข้า Express",
        sku: item.sku,
        barcode: item.barcode,
        product_name: item.product_name,
        quantity: item.quantity,
        location: item.location,
        warehouse: item.warehouse_name,
        warehouse_code: toExpressWhCode(item.warehouse_name),
        document_no: item.document_no,
        document_date: item.created_at,
        status: newStatus,
      });
    }
    refreshTaggedMap();
    syncStatusToSheet([{ document_no: item.document_no, sku: item.sku, status: newStatus, type: "TRANSFER" }]);
  };

  const handleToggleStatus = (id: string) => {
    const existing = taggedItemsMap.get(id);
    if (!existing) return;
    const nextStatus: ExpressSyncStatus = existing.status === "PENDING" ? "IMPORTED" : "PENDING";
    updateExpressItemStatus(id, nextStatus);
    refreshTaggedMap();
    if (existing.document_no) {
      syncStatusToSheet([{ document_no: existing.document_no, sku: existing.sku, status: nextStatus, type: "TRANSFER" }]);
    }
  };

  // Multi-Select
  const handleSelectAll = () => {
    if (selectedItemIds.size === filteredItems.length) {
      setSelectedItemIds(new Set());
    } else {
      setSelectedItemIds(new Set(filteredItems.map((i) => i.id)));
    }
  };

  const handleSelectItem = (id: string) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Batch Actions
  const handleBatchTag = (tagLabel: string) => {
    const selectedItems = allItems.filter((i) => selectedItemIds.has(i.id));
    if (selectedItems.length === 0) return;

    batchTagExpressItems(
      selectedItems.map((item) => ({
        id: item.id,
        type: "TRANSFER",
        tag: tagLabel || "ย้ายสินค้ารอนำเข้า Express",
        sku: item.sku,
        barcode: item.barcode,
        product_name: item.product_name,
        quantity: item.quantity,
        location: item.location,
        warehouse: item.warehouse_name,
        warehouse_code: toExpressWhCode(item.warehouse_name),
        document_no: item.document_no,
        document_date: item.created_at,
      }))
    );
    setShowTagModal(false);
  };

  const handleBatchUntag = () => {
    if (selectedItemIds.size === 0) return;
    batchUntagExpressItems(Array.from(selectedItemIds));
    setSelectedItemIds(new Set());
  };

  const handleBatchMarkStatus = (status: ExpressSyncStatus) => {
    if (selectedItemIds.size === 0) return;
    const ids = Array.from(selectedItemIds);
    batchUpdateExpressItemStatus(ids, status);
    refreshTaggedMap();
    const itemsToSync = allItems
      .filter((i) => selectedItemIds.has(i.id))
      .map((i) => ({ document_no: i.document_no, sku: i.sku, status, type: "TRANSFER" as const }));
    syncStatusToSheet(itemsToSync);
  };

  // Update specific row's warehouse route (source or destination)
  const handleUpdateRowWarehouse = useCallback(
    (item: (typeof allItems)[0], newFromWh: string, newToWh: string) => {
      const fromName = getWarehouseDisplayName(newFromWh);
      const toName = getWarehouseDisplayName(newToWh);
      const fromWhCode = toExpressWhCode(fromName);
      const toWhCode = toExpressWhCode(toName);

      tagExpressItem({
        id: item.id,
        type: "TRANSFER",
        tag: "ย้ายสินค้ารอนำเข้า Express",
        sku: item.sku,
        barcode: item.barcode,
        product_name: item.product_name,
        warehouse: `${fromName} -> ${toName}`,
        from_warehouse: fromName,
        to_warehouse: toName,
        from_warehouse_code: fromWhCode,
        to_warehouse_code: toWhCode,
        warehouse_code: fromWhCode,
        quantity: item.quantity,
        document_no: item.document_no,
        document_date: item.created_at,
        location: item.location,
      });

      refreshTaggedMap();

      // Fire-and-forget sync to status endpoint
      syncStatusToSheet([
        {
          document_no: item.document_no,
          sku: item.sku,
          status: (taggedItemsMap.get(item.id)?.status || "PENDING") as ExpressSyncStatus,
          type: "TRANSFER" as const,
        },
      ]);
    },
    [refreshTaggedMap, taggedItemsMap]
  );

  // Generate Tab-delimited row for an item
  const getItemExpressRowString = useCallback(
    (item: (typeof allItems)[0]) => {
      const parts: string[] = [];
      const fromWhCode = toExpressWhCode(item.from_warehouse_name || item.warehouse_name);
      const toWhCode = toExpressWhCode(item.to_warehouse_name || "");

      if (displayFields.barcode) parts.push(item.barcode);
      if (displayFields.productName) parts.push(item.product_name.replace(/\t/g, " "));
      if (displayFields.warehouse) {
        parts.push(toWhCode ? `${fromWhCode}\t${toWhCode}` : fromWhCode);
      }
      if (displayFields.quantity) parts.push(String(item.quantity));
      if (displayFields.sku) parts.push(item.sku);
      if (displayFields.location) parts.push(item.location);
      if (displayFields.docNo) parts.push(item.document_no);

      if (parts.length === 0) {
        const whStr = toWhCode ? `${fromWhCode}\t${toWhCode}` : fromWhCode;
        return `${item.barcode}\t${item.product_name.replace(/\t/g, " ")}\t${whStr}\t${item.quantity}`;
      }
      return parts.join("\t");
    },
    [displayFields]
  );

  // Copy Single Row with TAB separators
  const handleCopyRow = (item: (typeof allItems)[0]) => {
    const rowStr = getItemExpressRowString(item);
    navigator.clipboard.writeText(rowStr);
    setCopiedItemId(item.id);
    setTimeout(() => setCopiedItemId(null), 2000);
  };

  // Copy Single Barcode Only
  const handleCopySingleBarcode = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedItemSku(code);
    setTimeout(() => setCopiedItemSku(null), 2000);
  };

  // Copy All Filtered Rows
  const handleCopyExpressData = () => {
    if (filteredItems.length === 0) return;
    const lines = filteredItems.map((item) => getItemExpressRowString(item));
    const content = lines.join("\n");
    navigator.clipboard.writeText(content);
    setCopySuccess("คัดลอกข้อมูลทั้งหมดเรียบร้อยแล้ว!");
    setTimeout(() => setCopySuccess(null), 3000);
  };

  // Copy Only Selected Rows
  const handleCopySelectedRows = () => {
    const selectedItems = filteredItems.filter((i) => selectedItemIds.has(i.id));
    if (selectedItems.length === 0) return;
    const lines = selectedItems.map((item) => getItemExpressRowString(item));
    const content = lines.join("\n");
    navigator.clipboard.writeText(content);
    setCopySuccess(`คัดลอกเฉพาะ ${selectedItems.length} รายการที่เลือกเรียบร้อยแล้ว!`);
    setTimeout(() => setCopySuccess(null), 3000);
  };

  const handleDownloadExpressTxt = () => {
    if (filteredItems.length === 0) return;
    const headers: string[] = [];
    if (displayFields.barcode) headers.push("บาร์โค้ด");
    if (displayFields.productName) headers.push("ชื่อสินค้า");
    if (displayFields.warehouse) {
      headers.push("โกดังต้นทาง");
      headers.push("โกดังปลายทาง");
    }
    if (displayFields.quantity) headers.push("จำนวน");
    if (displayFields.sku) headers.push("รหัสสินค้า");
    if (displayFields.location) headers.push("ตำแหน่ง");
    if (displayFields.docNo) headers.push("เลขที่เอกสาร");

    const headerLine = (headers.length > 0 ? headers.join("\t") : "บาร์โค้ด\tชื่อสินค้า\tโกดังต้นทาง\tโกดังปลายทาง\tจำนวน") + "\n";
    const body = filteredItems.map((item) => getItemExpressRowString(item)).join("\n");

    const blob = new Blob([headerLine + body], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `express_transfer_${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePrintBarcodes = () => {
    window.print();
  };

  const toggleField = (field: keyof DisplayFields) => {
    setDisplayFields((prev) => ({ ...prev, [field]: !prev[field] }));
  };

  return (
    <div className="w-full max-w-full space-y-5 pb-12">
      {/* Top Action Toolbar */}
      <div className="flex flex-wrap items-center justify-end gap-2 bg-white p-3.5 sm:p-4 rounded-xl border border-[rgba(145,158,171,0.2)] shadow-sm print:hidden">
        <button
          type="button"
          onClick={handleCopyExpressData}
          className="px-4 py-2 rounded-xl bg-m3-secondary hover:bg-m3-secondary-dark text-white font-bold text-xs flex items-center gap-2 shadow-xs transition-all cursor-pointer"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
          </svg>
          <span>{copySuccess || "คัดลอกข้อมูลทั้งหมด"}</span>
        </button>

        <button
          type="button"
          onClick={handleDownloadExpressTxt}
          className="px-3.5 py-2 rounded-xl bg-white hover:bg-m3-grey-100 text-m3-grey-700 border border-[rgba(145,158,171,0.32)] font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
          title="ดาวน์โหลดไฟล์ .txt สำหรับ Express"
        >
          <svg className="w-4 h-4 text-m3-secondary-dark" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span>ดาวน์โหลด .txt</span>
        </button>

        <button
          type="button"
          onClick={handlePrintBarcodes}
          className="px-3.5 py-2 rounded-xl bg-white hover:bg-m3-grey-100 text-m3-grey-700 border border-[rgba(145,158,171,0.32)] font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
        >
          <svg className="w-4 h-4 text-m3-grey-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
          </svg>
          <span>พิมพ์ใบสแกน</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (!document.fullscreenElement) {
              document.documentElement.requestFullscreen().catch(() => {});
            } else {
              document.exitFullscreen().catch(() => {});
            }
          }}
          className="px-3.5 py-2 rounded-xl bg-m3-grey-800 hover:bg-m3-grey-800 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
          title="ขยายเต็มหน้าจอ (Fullscreen)"
        >
          <svg className="w-4 h-4 text-m3-grey-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4m0 0h4M4 4l5 5m11-5h-4m4 0v4m0 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
          </svg>
          <span>เต็มจอ</span>
        </button>
      </div>

      {/* Express Tagging & Batch Stats Bar (Clean Light Theme Cards) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 print:hidden">
        {/* All Items Card */}
        <div
          onClick={() => setTagFilter("ALL")}
          className={`p-4 rounded-xl border transition-all cursor-pointer ${
            tagFilter === "ALL"
              ? "bg-m3-grey-200 border-m3-grey-500 shadow-sm"
              : "bg-white border-[rgba(145,158,171,0.2)] hover:border-[rgba(145,158,171,0.32)] hover:bg-m3-grey-100/70 shadow-2xs"
          }`}
        >
          <div className="text-xs font-bold text-m3-grey-600">รายการย้ายทั้งหมด</div>
          <div className="text-2xl font-extrabold text-m3-grey-800 mt-1 tabular-nums">{tagStats.total}</div>
        </div>

        {/* Pending Card */}
        <div
          onClick={() => setTagFilter("PENDING")}
          className={`p-4 rounded-xl border transition-all cursor-pointer ${
            tagFilter === "PENDING"
              ? "bg-[rgba(255,171,0,0.16)] border-m3-warning shadow-sm"
              : "bg-white border-[rgba(145,158,171,0.2)] hover:border-[rgba(255,171,0,0.32)] hover:bg-[rgba(255,171,0,0.08)] shadow-2xs"
          }`}
        >
          <div className="text-xs font-bold text-m3-warning-dark">รอนำเข้า Express</div>
          <div className="text-2xl font-extrabold text-m3-warning-dark mt-1 tabular-nums">{tagStats.pendingCount}</div>
        </div>

        {/* Imported Card */}
        <div
          onClick={() => setTagFilter("IMPORTED")}
          className={`p-4 rounded-xl border transition-all cursor-pointer ${
            tagFilter === "IMPORTED"
              ? "bg-[rgba(0,167,111,0.16)] border-m3-primary shadow-sm"
              : "bg-white border-[rgba(145,158,171,0.2)] hover:border-[rgba(0,167,111,0.24)] hover:bg-[rgba(0,167,111,0.08)] shadow-2xs"
          }`}
        >
          <div className="text-xs font-bold text-m3-primary-darker">นำเข้าแล้ว</div>
          <div className="text-2xl font-extrabold text-m3-primary-darker mt-1 tabular-nums">{tagStats.importedCount}</div>
        </div>
      </div>

      {/* Filter Controls & Search (Clean Light Box) */}
      <div className="p-4 bg-white border border-[rgba(145,158,171,0.2)] rounded-xl space-y-3.5 shadow-2xs print:hidden">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          {/* Search Box */}
          <div className="sm:col-span-5 relative">
            <svg className="w-4 h-4 text-m3-grey-500 absolute left-3.5 top-1/2 -translate-y-1/2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหาบาร์โค้ด, SKU, สินค้า, แท็ก, โกดัง, เลขเอกสาร..."
              className="w-full pl-10 pr-8 py-2.5 min-h-[42px] bg-m3-grey-100 border border-[rgba(145,158,171,0.32)] rounded-xl text-sm text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-secondary focus:bg-white transition-all font-medium"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-m3-grey-500 hover:text-m3-grey-800"
              >
                ✕
              </button>
            )}
          </div>

          {/* Warehouse Selector */}
          <div className="sm:col-span-3">
            <ScrollSelect
              value={selectedWarehouse}
              onChange={setSelectedWarehouse}
              options={warehouseOptions}
              maxVisibleItems={4}
              title="เลือกคลังสินค้า"
            />
          </div>

          {/* Day / Month / Year Dropdowns */}
          <div className="sm:col-span-4 flex items-center gap-1.5">
            {/* วัน (Day) */}
            <ScrollSelect
              value={selectedDay}
              onChange={setSelectedDay}
              options={dayOptions}
              maxVisibleItems={4}
              title="เลือกวัน"
            />

            {/* เดือน (Month) */}
            <ScrollSelect
              value={selectedMonth}
              onChange={setSelectedMonth}
              options={monthOptions}
              maxVisibleItems={4}
              title="เลือกเดือน"
            />

            {/* ปี (Year) */}
            <ScrollSelect
              value={selectedYear}
              onChange={setSelectedYear}
              options={yearOptions}
              maxVisibleItems={4}
              title="เลือกปี"
            />

            {(selectedDay !== "ALL" || selectedMonth !== "ALL" || selectedYear !== "ALL") && (
              <button
                type="button"
                onClick={resetDateFilter}
                aria-label="ล้างตัวกรองวันที่"
                className="px-2.5 py-2 min-h-[42px] text-sm text-m3-error-dark hover:bg-[rgba(255,86,48,0.08)] rounded-xl font-bold cursor-pointer flex-shrink-0 border border-[rgba(255,86,48,0.24)]"
                title="ล้างตัวกรองวันที่"
              >
                ✕
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Items Content (Clean Light Card Design) */}
      <div className="space-y-4">
        {/* Printable Header */}
        <div className="hidden print:block text-center mb-6 pb-3 border-b-2 border-black">
          <h1 className="text-xl font-bold text-black">ใบสแกนบาร์โค้ดย้ายสินค้า — Express ERP</h1>
          <p className="text-xs text-m3-grey-600 mt-1">
            วันที่พิมพ์: {new Date().toLocaleDateString("th-TH")} | รวม {filteredItems.length} รายการ
          </p>
        </div>

        {loading ? (
          <div className="rounded-xl p-16 text-center border border-[rgba(145,158,171,0.2)] bg-white shadow-sm">
            <div className="w-8 h-8 border-3 border-m3-secondary border-t-transparent rounded-full animate-spin mx-auto mb-4" />
            <p className="text-m3-grey-600 text-sm font-medium">กำลังโหลดข้อมูลรายการย้ายสินค้า...</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-xl p-16 text-center border border-[rgba(145,158,171,0.2)] bg-white shadow-sm">
            <div className="w-14 h-14 rounded-full bg-m3-grey-200 flex items-center justify-center mx-auto mb-3 text-m3-grey-500">
              <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
              </svg>
            </div>
            <h3 className="text-base font-bold text-m3-grey-800 mb-1">ไม่พบรายการย้ายสินค้าที่ตรงกับเงื่อนไข</h3>
          </div>
        ) : (
          /* Table View */
          <div className="bg-white rounded-xl border border-[rgba(145,158,171,0.2)] shadow-xs overflow-hidden print:border-black">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-m3-grey-100/95 border-b border-[rgba(145,158,171,0.2)] text-m3-grey-700 text-sm font-bold tracking-normal print:bg-white">
                    <th className="py-3.5 px-3 text-center w-14 text-sm font-bold text-m3-grey-700">ลำดับ</th>
                    <th className="py-3.5 px-3 whitespace-nowrap text-sm font-bold text-m3-grey-700">เลขที่เอกสาร</th>
                    <th className="py-3.5 px-3 text-center whitespace-nowrap text-sm font-bold text-m3-grey-700">บาร์โค้ด</th>
                    <th className="py-3.5 px-3 whitespace-nowrap text-sm font-bold text-m3-grey-700">รหัสสินค้า</th>
                    <th className="py-3.5 px-3 min-w-[220px] text-sm font-bold text-m3-grey-700">ชื่อสินค้า</th>
                    <th className="py-3.5 px-3 whitespace-nowrap text-center text-sm font-bold text-m3-grey-700">คลังสินค้า</th>
                    <th className="py-3.5 px-3 whitespace-nowrap text-center text-sm font-bold text-m3-grey-700">ตำแหน่ง</th>
                    <th className="py-3.5 px-3 text-right whitespace-nowrap text-sm font-bold text-m3-grey-700">จำนวน</th>
                    <th className="py-3.5 px-3 text-center whitespace-nowrap print:hidden text-sm font-bold text-m3-grey-700">สถานะ Express</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[rgba(145,158,171,0.2)] text-sm">
                  {filteredItems.map((item, idx) => {
                    const barcodeValue = item.barcode || item.sku;
                    const isRowCopied = copiedItemId === item.id;
                    const isBarcodeCopied = copiedItemSku === barcodeValue;
                    const isSelected = selectedItemIds.has(item.id);
                    const tagged = taggedItemsMap.get(item.id);
                    const effectiveStatus: ExpressSyncStatus = tagged?.status || "PENDING";
                    const isImported = effectiveStatus === "IMPORTED";

                    return (
                      <tr
                        key={`${item.id}-${idx}`}
                        className={`transition-colors border-b ${
                          isImported
                            ? "!bg-[rgba(0,167,111,0.16)] hover:!bg-[rgba(0,167,111,0.24)] border-[rgba(0,167,111,0.24)]"
                            : isSelected
                            ? "bg-[rgba(142,51,255,0.08)] hover:bg-[rgba(142,51,255,0.16)] border-[rgba(145,158,171,0.2)]"
                            : "hover:bg-m3-grey-100/90 border-[rgba(145,158,171,0.2)]"
                        }`}
                      >
                        {/* 1. ลำดับ */}
                        <td className={`py-3 px-3 text-center font-bold tabular-nums text-sm text-m3-grey-600 ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          {idx + 1}
                        </td>

                        {/* 2. เลขที่เอกสาร */}
                        <td className={`py-3 px-3 whitespace-nowrap ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          <div className="tabular-nums font-bold text-m3-grey-800 text-sm">
                            {item.document_no}
                          </div>
                          {item.created_at && (
                            <div className="text-xs text-m3-grey-500 tabular-nums mt-0.5">
                              {item.created_at}
                            </div>
                          )}
                        </td>

                        {/* 3. บาร์โค้ด (รูปบาร์โค้ด) */}
                        <td className={`py-2.5 px-3 whitespace-nowrap text-center ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          <div className="flex flex-col items-center justify-center gap-1">
                            <BarcodeSvg
                              value={barcodeValue}
                              height={40}
                              width={1.4}
                              fontSize={12}
                              showText={true}
                            />
                            <button
                              type="button"
                              onClick={() => handleCopySingleBarcode(barcodeValue)}
                              className="text-xs tabular-nums text-m3-grey-600 hover:text-m3-secondary-dark px-2 py-0.5 rounded hover:bg-m3-grey-200 transition-colors cursor-pointer inline-flex items-center gap-1 print:hidden"
                              title="คัดลอกเฉพาะเลขบาร์โค้ด"
                            >
                              {isBarcodeCopied ? (
                                <span className="text-m3-primary-dark font-bold">✓ คัดลอกแล้ว</span>
                              ) : (
                                <>
                                  <svg className="w-3.5 h-3.5 text-m3-grey-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                  </svg>
                                  <span>คัดลอกเลข</span>
                                </>
                              )}
                            </button>
                          </div>
                        </td>

                        {/* 4. รหัสสินค้า */}
                        <td className={`py-3 px-3 whitespace-nowrap tabular-nums font-bold text-m3-grey-800 text-sm ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          {item.sku || "-"}
                        </td>

                        {/* 5. ชื่อสินค้า */}
                        <td className={`py-3 px-3 min-w-[220px] ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          <div className="text-m3-grey-800 font-semibold text-sm leading-snug" title={item.product_name}>
                            {item.product_name}
                          </div>
                        </td>

                        {/* 6. คลังสินค้า (สามารถกดเปลี่ยนโกดังต้นทาง-ปลายทางได้ทันที) */}
                        <td className={`py-3 px-3 whitespace-nowrap text-center text-sm ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          <div className="inline-flex items-center gap-1 text-m3-grey-800 font-medium">
                            <select
                              value={getWarehouseName(item.from_warehouse_name || item.warehouse_name)}
                              onChange={(e) => handleUpdateRowWarehouse(item, e.target.value, item.to_warehouse_name || "สำนักงานใหญ่")}
                              className="bg-white hover:bg-m3-grey-100 border border-[rgba(145,158,171,0.32)] text-m3-grey-800 text-xs font-semibold rounded-lg px-2 py-1 outline-none cursor-pointer shadow-sm hover:border-m3-grey-500 transition-colors"
                              title="เลือกโกดังต้นทาง"
                            >
                              {WAREHOUSE_SELECT_OPTIONS.map((w) => (
                                <option key={w.id} value={w.name}>{w.label}</option>
                              ))}
                            </select>

                            <span className="text-m3-grey-500 font-bold px-0.5">➔</span>

                            <select
                              value={getWarehouseName(item.to_warehouse_name || "สำนักงานใหญ่")}
                              onChange={(e) => handleUpdateRowWarehouse(item, item.from_warehouse_name || item.warehouse_name, e.target.value)}
                              className="bg-[rgba(142,51,255,0.08)] hover:bg-[rgba(142,51,255,0.16)] border border-[rgba(142,51,255,0.32)] text-m3-secondary-dark text-xs font-bold rounded-lg px-2 py-1 outline-none cursor-pointer shadow-sm hover:border-m3-secondary transition-colors"
                              title="เลือกโกดังปลายทาง"
                            >
                              {WAREHOUSE_SELECT_OPTIONS.map((w) => (
                                <option key={w.id} value={w.name}>{w.label}</option>
                              ))}
                            </select>
                          </div>
                        </td>

                        {/* 7. ตำแหน่ง */}
                        <td className={`py-3 px-3 whitespace-nowrap text-center text-sm ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          <span className="tabular-nums font-bold text-m3-grey-800 text-sm">
                            {item.location && item.location !== "-" ? item.location : "-"}
                          </span>
                        </td>

                        {/* 8. จำนวน */}
                        <td className={`py-3 px-3 text-right whitespace-nowrap ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          <span className="tabular-nums font-bold text-m3-grey-800 text-base">
                            {item.quantity.toLocaleString()} <span className="font-normal text-m3-grey-600 text-xs">ชิ้น</span>
                          </span>
                        </td>

                        {/* 8. สถานะ Express */}
                        <td className={`py-3 px-3 text-center whitespace-nowrap print:hidden ${isImported ? "!bg-[rgba(0,167,111,0.16)]" : ""}`}>
                          <select
                            value={effectiveStatus}
                            onChange={(e) => handleSetStatus(item, e.target.value as ExpressSyncStatus)}
                            className={`px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-bold border transition-all cursor-pointer outline-none ${
                              isImported
                                ? "bg-[rgba(0,167,111,0.08)] text-m3-primary-darker border-[rgba(0,167,111,0.24)] hover:bg-[rgba(0,167,111,0.16)]"
                                : "bg-[rgba(255,171,0,0.08)] text-m3-warning-dark border-[rgba(255,171,0,0.32)] hover:bg-[rgba(255,171,0,0.16)]"
                            }`}
                          >
                            <option value="PENDING">รอนำเข้า</option>
                            <option value="IMPORTED">นำเข้าแล้ว</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Batch Tag Input Modal (Clean Light Design) */}
      {showTagModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-m3-grey-800/40">
          <div className="w-full max-w-md bg-white border border-[rgba(145,158,171,0.2)] rounded-xl p-5 space-y-4 shadow-m3-dropdown animate-in fade-in zoom-in-95">
            <h3 className="text-base font-bold text-m3-grey-800 flex items-center gap-2">
              <span>กำหนดชื่อแท็กสำหรับ Express</span>
              <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[rgba(0,167,111,0.16)] text-m3-primary-darker">
                {selectedItemIds.size} รายการ
              </span>
            </h3>

            <input
              type="text"
              value={customTagInput}
              onChange={(e) => setCustomTagInput(e.target.value)}
              placeholder="ระบุชื่อแท็ก..."
              className="w-full px-3.5 py-2.5 bg-m3-grey-100 border border-[rgba(145,158,171,0.32)] rounded-xl text-sm text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-secondary focus:bg-white"
            />

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowTagModal(false)}
                className="px-4 py-2 rounded-xl bg-m3-grey-200 hover:bg-m3-grey-300 text-m3-grey-700 text-xs font-bold cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={() => handleBatchTag(customTagInput)}
                className="px-5 py-2 rounded-xl bg-m3-secondary hover:bg-m3-secondary-dark text-white text-xs font-bold shadow-sm cursor-pointer"
              >
                บันทึกแท็ก
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

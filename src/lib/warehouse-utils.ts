import type { Location } from "@/types/models";
import { OFFICE_LOCATION_CODE } from "@/lib/office";

const ACTIVE_WH_KEY = "stockify_active_warehouse";

/**
 * Normalizes any warehouse identifier into the canonical warehouse_id format (wh-01..wh-06).
 * Supports: wh-01, wh-1, wh01, wh1, โกดัง1, โกดัง 1, สำนักงานใหญ่, and plain digit 1-6.
 */
export function normalizeWarehouseId(val: string | null | undefined): string {
  if (!val) return "wh-01";
  let str = String(val).trim().toLowerCase();

  // 0. Handle "สำนักงานใหญ่" explicitly
  if (str.includes("สำนักงานใหญ่")) return "wh-06";

  // 1. Extract from URL query string
  if (str.includes("warehouse_id=") || str.includes("wh=")) {
    try {
      const match =
        str.match(/[?&](?:warehouse_id|wh)=([^&]+)/) ||
        str.match(/(?:warehouse_id|wh)=([^&]+)/);
      if (match && match[1]) {
        str = decodeURIComponent(match[1]).trim().toLowerCase();
      }
    } catch {}
  }

  // 2. Already canonical: wh-01..wh-06
  if (/^wh-0[1-6]$/.test(str)) return str;

  // 3. Legacy wh-1..wh-6 → wh-01..wh-06
  if (/^wh-[1-6]$/.test(str)) return `wh-0${str.slice(-1)}`;

  // 4. wh01..wh06 or wh1..wh6
  const whNum = str.match(/^wh0?([1-6])$/);
  if (whNum) return `wh-0${whNum[1]}`;

  // 5. Thai format: "โกดัง1".."โกดัง6" or "โกดัง 1".."โกดัง 6"
  const thaiNum = str.match(/โกดัง\s*([1-6])/);
  if (thaiNum) return `wh-0${thaiNum[1]}`;

  // 6. Standalone digit 1-6
  if (/^[1-6]$/.test(str)) return `wh-0${str}`;

  return "wh-01";
}

/**
 * Detects if a scanned barcode or input string represents a warehouse code (e.g. WH-01..WH-06, WH1..WH6, โกดัง1..โกดัง6, สำนักงานใหญ่).
 * Returns canonical warehouse_id (wh-01..wh-06) if matched, or null if not a warehouse barcode.
 */
export function detectWarehouseCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const s = code.trim().toLowerCase();
  if (!s) return null;

  // Handle "สำนักงานใหญ่" explicitly
  if (s.includes("สำนักงานใหญ่")) return "wh-06";

  // Support scanned URLs containing /w/wh-01, /w/1, /wh/wh-01, warehouse_id=wh-01, wh=wh-01
  if (s.includes("http://") || s.includes("https://") || s.includes("/w/") || s.includes("/wh/")) {
    const urlMatch =
      s.match(/(?:\/w\/|\/wh\/|warehouse_id=|wh=)(wh-0?[1-6]|wh0?[1-6]|[1-6])/i);
    if (urlMatch && urlMatch[1]) {
      return normalizeWarehouseId(urlMatch[1]);
    }
  }

  if (/^wh-0[1-6]$/.test(s)) return s;
  if (/^wh-[1-6]$/.test(s)) return `wh-0${s.slice(-1)}`;
  if (/^wh0?[1-6]$/.test(s)) return `wh-0${s.slice(-1)}`;
  if (/^warehouse-0?[1-6]$/.test(s)) return `wh-0${s.slice(-1)}`;
  if (/^warehouse0?[1-6]$/.test(s)) return `wh-0${s.slice(-1)}`;

  const thaiMatch = s.match(/^โกดัง\s*([1-6])$/);
  if (thaiMatch) return `wh-0${thaiMatch[1]}`;

  return null;
}

/**
 * Saves the active warehouse ID to localStorage and sessionStorage.
 */
export function setActiveWarehouse(whId: string): string {
  const normalized = normalizeWarehouseId(whId);
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(ACTIVE_WH_KEY, normalized);
      sessionStorage.setItem(ACTIVE_WH_KEY, normalized);
    } catch {
      // Ignore storage errors (e.g. incognito restriction)
    }
  }
  return normalized;
}

/**
 * Gets the current active warehouse ID.
 * Priority: 1. Explicit whParam -> 2. window.location.search -> 3. localStorage/sessionStorage -> 4. Default "wh-01"
 * The URL is ALWAYS the source of truth when present — localStorage is only a fallback.
 */
export function getActiveWarehouse(whParam?: string | null): string {
  // 1. Explicit parameter provided (e.g. from useSearchParams or a redirect)
  if (whParam && whParam.trim().length > 0) {
    return setActiveWarehouse(whParam);
  }

  // 2. Read from window.location.search directly (always accurate on client)
  if (typeof window !== "undefined") {
    try {
      const search = window.location.search;
      if (search && (search.includes("warehouse_id=") || search.includes("wh="))) {
        const params = new URLSearchParams(search);
        const urlWh = params.get("warehouse_id") || params.get("wh");
        if (urlWh && urlWh.trim().length > 0) {
          // URL param found — this is authoritative, update storage and return
          return setActiveWarehouse(urlWh);
        }
      }

      // 3. No URL param — fall back to sessionStorage then localStorage
      const stored =
        sessionStorage.getItem(ACTIVE_WH_KEY) ||
        localStorage.getItem(ACTIVE_WH_KEY);
      if (stored) {
        return normalizeWarehouseId(stored);
      }
    } catch {
      // Fallback
    }
  }

  return "wh-01";
}


/**
 * Returns user-friendly Thai display name for a warehouse ID or raw name.
 */
export function getWarehouseName(whId: string): string {
  const normalized = normalizeWarehouseId(whId);
  const names: Record<string, string> = {
    "wh-01": "โกดัง1",
    "wh-02": "โกดัง2",
    "wh-03": "โกดัง3",
    "wh-04": "โกดัง4",
    "wh-05": "โกดัง5",
    "wh-06": "สำนักงานใหญ่",
  };
  return names[normalized] || "โกดัง1";
}

/**
 * Returns user-friendly Thai display name from any warehouse input.
 */
export function getWarehouseDisplayName(raw: string | undefined | null): string {
  if (!raw) return "-";
  const str = String(raw).trim();
  if (str === "-" || str === "null" || str === "undefined") return "-";
  if (str.includes("สำนักงานใหญ่")) return "สำนักงานใหญ่";
  return getWarehouseName(str);
}

/**
 * Detects the canonical warehouse ID (wh-01..wh-06) from a shelf / location code or name.
 * E.g. "1K11-2A" -> "wh-01", "2K11-2A" -> "wh-02", "3A-01" -> "wh-03", "WH4-A1" -> "wh-04", etc.
 */
export function detectWarehouseFromLocation(loc: string | null | undefined): string | null {
  if (!loc) return null;
  const s = String(loc).trim().toLowerCase();
  if (!s || s === "-" || s === "null" || s === "undefined" || s === "a1" || s === "a01" || s === "ตำแหน่งเริ่มต้น") {
    return null;
  }

  // 1. Explicit warehouse tag inside location string, e.g. "loc-wh-02-A1", "wh-01", "wh02", "wh1"
  const whMatch = s.match(/(?:wh-?0?|warehouse-?0?|โกดัง\s*)([1-6])/i);
  if (whMatch) {
    return `wh-0${whMatch[1]}`;
  }

  // 2. HQ / สำนักงานใหญ่
  if (s === OFFICE_LOCATION_CODE.toLowerCase() || s.includes("hq") || s.includes("สำนักงานใหญ่") || s.includes("wh-06") || s.includes("wh6")) {
    return "wh-06";
  }

  // 3. Leading digit shelf codes, e.g. "1K11-2A", "1A-01", "2K11-2A", "3B-05", "4C-12", "5D-01"
  const cleanLoc = s.replace(/^loc-/, "").replace(/^#/, "").trim();
  const leadingNumMatch = cleanLoc.match(/^([1-6])([a-z0-9\-_/]+)/i);
  if (leadingNumMatch) {
    return `wh-0${leadingNumMatch[1]}`;
  }

  return null;
}

/**
 * Generates default fallback locations for a warehouse.
 * Used only when no real locations exist in the database.
 */
export function getDefaultLocationsForWarehouse(whId: string): Location[] {
  const normalized = normalizeWarehouseId(whId);
  const whNum = normalized.replace(/^wh-0?/, "");
  const whCode = `WH${whNum}`;

  return [
    {
      location_id: `loc-${normalized}-A1`,
      warehouse_id: normalized,
      location_code: `${whCode}-A01`,
      location_name: `${whCode}-A01`,
      description: `ตำแหน่ง A01 (${getWarehouseName(normalized)})`,
      active: true,
      created_at: "",
      updated_at: "",
    },
    {
      location_id: `loc-${normalized}-A2`,
      warehouse_id: normalized,
      location_code: `${whCode}-A02`,
      location_name: `${whCode}-A02`,
      description: `ตำแหน่ง A02 (${getWarehouseName(normalized)})`,
      active: true,
      created_at: "",
      updated_at: "",
    },
    {
      location_id: `loc-${normalized}-B1`,
      warehouse_id: normalized,
      location_code: `${whCode}-B01`,
      location_name: `${whCode}-B01`,
      description: `ตำแหน่ง B01 (${getWarehouseName(normalized)})`,
      active: true,
      created_at: "",
      updated_at: "",
    },
  ];
}

/**
 * Generates default fallback shelves for a location.
 */
export function getDefaultShelvesForLocation(locationId: string): any[] {
  return [
    {
      shelf_id: `shelf-${locationId}-S1`,
      location_id: locationId,
      shelf_code: `${locationId}-S01`,
      shelf_name: `ชั้นวาง 1`,
      level: 1,
      active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      shelf_id: `shelf-${locationId}-S2`,
      location_id: locationId,
      shelf_code: `${locationId}-S02`,
      shelf_name: `ชั้นวาง 2`,
      level: 2,
      active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ];
}


/** Extract warehouse 1-6 from ids like wh-05, WH-5, 5, or โกดัง 5. Returns null if uncertain. */
export function warehouseNumber(value: string | undefined) {
  if (!value?.trim()) return null;
  const lower = value.trim().toLowerCase();
  if (lower.includes("สำนักงานใหญ่")) return 6;
  const match = lower.match(/^wh-0?([1-6])$/) || lower.match(/^wh0?([1-6])$/) ||
    lower.match(/^([1-6])$/) || lower.match(/โกดัง\s*([1-6])/);
  return match ? Number(match[1]) : null;
}

/** True only when the row clearly names a different warehouse 1-6. Uncertain values do not block import. */
export function isForeignWarehouseRow(rowWarehouse: string | undefined, ...idents: string[]) {
  const rowNo = warehouseNumber(rowWarehouse);
  if (rowNo == null) return false;
  const identNos = [...new Set(idents.map(warehouseNumber).filter((n): n is number => n != null))];
  if (!identNos.length) return false;
  return !identNos.includes(rowNo);
}

/** Compare a report's warehouse label with the selected warehouse and its code/name. */
export function sameWarehouseRef(value: string | undefined, ...idents: string[]) {
  return !isForeignWarehouseRow(value, ...idents);
}

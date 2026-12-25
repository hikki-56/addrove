import type { Warehouse } from "@/types/models";

export const OFFICE_LOCATION_CODE = "OFFICE";

export function findOfficeLocation<T extends { location_code: string }>(locations: readonly T[], code: string): T | undefined {
  const target = code.trim().toUpperCase();
  if (!target) return undefined;
  return locations.find(location => location.location_code.trim().toUpperCase() === target);
}

export function hasOfficeBarcode(barcode: string): boolean {
  return /^\d{13}$/.test(barcode.trim());
}

export function hasOfficeInventoryBarcode(barcode: string): boolean {
  return /^\d{8}$/.test(barcode.trim()) || hasOfficeBarcode(barcode);
}

// The existing headquarters (K6) is the office warehouse.
export function isOfficeWarehouse(warehouse: Warehouse): boolean {
  return /^wh-0?6$/i.test(warehouse.warehouse_id) || /^wh-?0?6$/i.test(warehouse.warehouse_code);
}

export function matchesOfficeSearch(item: { sku: string; barcode: string; product_name: string; location_code?: string }, search: string): boolean {
  const term = search.trim().toLocaleLowerCase();
  if (!term) return true;
  const barcodeMatch = /^\d{4}$/.test(term) ? item.barcode.trim().endsWith(term) : item.barcode.includes(term);
  return barcodeMatch || [item.sku, item.product_name, item.location_code || ""]
    .some((value) => value.toLocaleLowerCase().includes(term));
}

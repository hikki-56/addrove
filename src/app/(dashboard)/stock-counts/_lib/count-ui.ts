import { resolveWarehouseQrBaseUrl } from "@/app/(dashboard)/warehouses/qr/_lib/warehouse-qr-url";

export function countEntryUrl(
  path: string,
  origin: string,
  environment = process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV,
) {
  // Production deployment URLs can require Vercel login. Preview and local invites use their own signing keys.
  const base = environment === "production" ? resolveWarehouseQrBaseUrl(origin) : origin;
  return new URL(path, base).href;
}

export function formatSavedNotice(saved: { sku: string; shelf_code: string; quantity: number; base_unit: string }) {
  return `บันทึกแล้ว · ${saved.sku} · ตำแหน่ง ${saved.shelf_code} · ${saved.quantity} ${saved.base_unit}`;
}

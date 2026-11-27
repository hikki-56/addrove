import { cleanSkuStripHash } from "@/lib/sku";
import type { Product } from "@/types/models";

export type OfficeInvoiceMatchStatus = "ok" | "unmatched" | "ambiguous" | "unit_mismatch";

export interface OfficeInvoiceMatch {
  product?: Product;
  status: OfficeInvoiceMatchStatus;
}

function exactSku(code: string, products: Product[]): Product[] {
  const trimmed = code.trim();
  const exact = products.filter((product) => product.sku.trim() === trimmed);
  if (exact.length) return exact;
  const lower = trimmed.toLowerCase();
  return products.filter((product) => product.sku.trim().toLowerCase() === lower);
}

function normalizedSku(code: string, products: Product[]): Product[] {
  const key = cleanSkuStripHash(code);
  if (!key) return [];
  return products.filter((product) => cleanSkuStripHash(product.sku) === key);
}

function expressCode(desc: string): string | null {
  const match = desc.trim().match(/^(\d{4})(?!\d)/);
  return match ? match[1] : null;
}

function matchExpressCode(code: string, products: Product[]): Product[] {
  if (!code) return [];
  return products.filter((product) => {
    const name = product.product_name.trim();
    if (name === code || name.startsWith(`${code}`) && (name.length === 4 || !/\d/.test(name[4] ?? ""))) {
      return true;
    }
    const barcode = product.barcode.trim();
    return /^\d{13}$/.test(barcode) && barcode.endsWith(code);
  });
}

function normName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function matchNameFallback(code: string, desc: string, products: Product[]): Product[] {
  const keys = [normName(code), desc ? normName(desc) : ""].filter((key) => key.length >= 4);
  const found: Product[] = [];
  for (const key of keys) {
    for (const product of products) {
      const name = normName(product.product_name || "");
      if (!name) continue;
      if (name === key || name.startsWith(key) || key.startsWith(name)) {
        if (!found.includes(product)) found.push(product);
      }
    }
    if (found.length) return found;
  }
  return found;
}

function preferExact(code: string, matches: Product[]): Product[] {
  if (matches.length <= 1) return matches;
  const exact = exactSku(code, matches);
  return exact.length ? exact : matches;
}

function unitsEqual(fileUnit: string, baseUnit: string): boolean {
  return fileUnit.trim() === (baseUnit || "ชิ้น").trim();
}

export function matchOfficeInvoiceProduct(
  code: string,
  desc: string,
  unit: string,
  products: Product[],
): OfficeInvoiceMatch {
  const catalog = products.filter((product) => product.active !== false);
  let matches = exactSku(code, catalog);
  if (!matches.length) matches = preferExact(code, normalizedSku(code, catalog));
  if (!matches.length) {
    const alias = expressCode(desc);
    if (alias) matches = matchExpressCode(alias, catalog);
  }
  if (!matches.length) matches = matchNameFallback(code, desc, catalog);
  if (matches.length > 1) return { status: "ambiguous" };
  if (!matches.length) return { status: "unmatched" };
  const product = matches[0];
  if (!unitsEqual(unit, product.base_unit || "ชิ้น")) {
    return { product, status: "unit_mismatch" };
  }
  return { product, status: "ok" };
}

export function extractExpressItemCode(desc: string): string | null {
  return expressCode(desc);
}

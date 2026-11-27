import type { OfficeInvoiceSkipped } from "@/lib/office-invoice-report";

export type OfficeCutLineStatus =
  | "ok"
  | "unmatched"
  | "ambiguous"
  | "unit_mismatch"
  | "insufficient"
  | "already_cut";

export type OfficeCutInvoiceStatus = "ok" | "blocked" | "already_cut";

export interface OfficeCutPreviewLine {
  code: string;
  desc: string;
  qty: number;
  unit: string;
  sku?: string;
  product_id?: string;
  product_name?: string;
  base_unit?: string;
  office_qty: number;
  status: OfficeCutLineStatus;
}

export interface OfficeCutPreviewInvoice {
  invoice_no: string;
  date: string;
  customer: string;
  salesperson: string;
  status: OfficeCutInvoiceStatus;
  document_no?: string;
  lines: OfficeCutPreviewLine[];
}

export interface OfficeCutPreview {
  file_name: string;
  invoices: OfficeCutPreviewInvoice[];
  skipped: OfficeInvoiceSkipped[];
  blocked: boolean;
  blocker_count: number;
  already_cut_count: number;
  pending_count: number;
}

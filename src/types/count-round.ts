export interface CountRound {
  reference_id: number | null;
  round_id: string;
  opened_at: string;
  closed_at: string | null;
  opened_by: string;
}

export interface CountProduct {
  product_id: string;
  sku: string;
  product_name: string;
  base_unit: string;
}

export interface ScannedCountProduct extends CountProduct {
  barcode: string;
}

export interface CountEntry extends CountProduct {
  request_id: string;
  shelf_code: string;
  quantity: number;
  counter_name: string;
  counted_at: string;
}

export interface CountShelf {
  shelf_code: string;
  counted_by: string;
  counter_name: string;
  occupied: boolean;
  finished_at: string | null;
}

export interface RoundReport {
  reference?: CountReferenceFile;
  expected?: (CountProduct & { shelf_code: string; expected_qty: number })[];
  round: CountRound;
  shelves: CountShelf[];
  entries: (CountEntry & { barcode: string })[];
}

export interface CountReferenceFile {
  id: number;
  file_name: string;
  row_count: number;
}

export interface LiveCountRow extends CountProduct {
  counter_name: string;
  warehouse_name: string;
  round_id: string;
  reference_id: number | null;
  expected: number | null;
  counted: number;
  counted_at: string;
}

export interface CountReferenceRow {
  row: number;
  code: string;
  shelf: string;
  quantity: number;
  warehouse?: string;
}

export interface ProductComparison {
  hasReference: boolean;
  shelves: { shelf_code: string; expected_qty: number | null; counted_qty: number | null }[];
}

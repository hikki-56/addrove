export interface ProductionBomMaterial {
  item_id: number;
  product_id: string;
  sku: string;
  name: string;
  barcode: string;
  qty: number;
  unit: string;
  stock_unit: string;
  warehouse_id: string;
  is_primary: number;
  role_confirmed?: boolean;
  waste_percentage: number;
}

export interface ProductionBomFormula {
  bom_id: string;
  product_id: string;
  sku: string;
  name: string;
  label: string;
  unit: string;
  stock_unit: string;
  base_qty: number;
  items: ProductionBomMaterial[];
  revision?: string;
  /** Last committed change to the master recipe; optional in older job snapshots. */
  edited_at?: string | null;
}

/** Each factor means stock units per one recipe unit, explicitly supplied for mismatches. */
export interface ProductionBomSelection {
  bom_id: string;
  fg_factor?: number;
  material_factors?: Record<string, number>;
  material_roles?: Record<string, 0 | 1>;
  /** Pickup location per recipe item, saved with the job rather than the master BOM. */
  material_locations?: Record<string, string>;
  /** Further pickup locations in the same warehouse, drawn in order after `material_locations`. */
  material_extra_locations?: Record<string, string[]>;
  revision?: string;
  all_materials_confirmed?: boolean;
}

export interface ProductionCapacity {
  product_id: string;
  bom_id: string;
  quantity: number | null;
  unit: string;
  /** Recipe exists but needs catalog or material data before production. */
  issue?: string;
}

export interface ProductionMaterialRequirement extends ProductionBomMaterial {
  recipe_qty: number;
  stock_qty: number | null;
  factor: number | null;
  on_hand?: number;
  reserved?: number;
  available?: number;
  shortage?: number;
}

export interface ProductionBomPreview {
  formula: ProductionBomFormula;
  target_qty: number;
  fg_factor: number | null;
  finished_stock_qty: number | null;
  materials: ProductionMaterialRequirement[];
  issues: string[];
  main_capacity?: number | null;
}

export interface ProductionMaterialStockLocation {
  product_id: string;
  location_id: string;
  location_code: string;
  location_name: string;
  quantity: number;
  available?: number;
}

export interface ProductionMaterialPlan {
  snapshot: ProductionBomFormula;
  selection: ProductionBomSelection;
  /** Current warehouse 2 stock, read separately from the frozen recipe. */
  stock_locations?: ProductionMaterialStockLocation[];
  parent_job_no?: string;
  backorder_job_no?: string;
}

export interface ProductionMaterialActual {
  item_id: number;
  /** Usage for good output, adjustable when cumulative good output exceeds the target. */
  used_qty: number;
  /** Additional material loss by SKU, excluded from used_qty and deducted separately. */
  scrap_qty: number;
  scrap_cause: string;
}

export interface ExtraMaterialActual extends Omit<ProductionMaterialActual, "item_id"> {
  product_id: string;
  location_id: string;
  stock_unit: string;
}

export interface ReportMaterialOption {
  product_id: string;
  sku: string;
  name: string;
  stock_unit: string;
  location_id: string;
  location_code: string;
  quantity: number;
}

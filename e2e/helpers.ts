import { expect, type Page } from "@playwright/test";
import { randomInt, randomUUID } from "node:crypto";
import { Client } from "pg";
import { accounts, databaseURL, product } from "./settings.mjs";

export async function login(page: Page, role: keyof typeof accounts = "admin") {
  await page.goto("/login");
  await page.getByLabel("อีเมลหรือชื่อผู้ใช้", { exact: true }).fill(accounts[role].email);
  await page.getByLabel("รหัสผ่าน", { exact: true }).fill(accounts[role].password);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page).toHaveURL(role === "approver" ? /\/movements\/transfer(?:\?|$)/ : /\/dashboard(?:\?|$)/);
  await expect(page.locator("main")).toBeVisible();
}

export async function databaseRows(sql: string, values: unknown[] = []) {
  // Always connect to the local database owned by e2e/server.mjs; never DATABASE_URL.
  const client = new Client({ connectionString: databaseURL });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

export async function stockQuantity() {
  const [row] = await databaseRows("SELECT COALESCE(sum(quantity),0)::int AS quantity FROM stock_summary WHERE product_id=$1 AND warehouse_id='wh-01'", [product.id]);
  return row.quantity as number;
}

export async function createStockFixture(prefix: string, warehouse = "wh-01", quantity = 30) {
  const sku = `E2E-${prefix}-${randomUUID().slice(0, 8)}`;
  const item = { id: `prod-${sku}`, sku, name: `ทดสอบ ${sku}`, barcode: String(randomInt(1_000_000_000_000, 9_000_000_000_000)) };
  await databaseRows("INSERT INTO products(product_id,sku,product_name,barcode,category,base_unit,minimum_stock,units_per_carton) VALUES($1,$2,$3,$4,'ทดสอบ','ชิ้น',0,1)", [item.id, item.sku, item.name, item.barcode]);
  await databaseRows("INSERT INTO stock_summary(product_id,warehouse_id,location_id,quantity,opening_quantity) VALUES($1,$2,$3,$4,$4)", [item.id, warehouse, warehouse === "wh-01" ? "loc-e2e-a1" : "loc-e2e-b1", quantity]);
  return item;
}

export async function mutate(page: Page, pathname: string, action: () => Promise<unknown>, method = "POST") {
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === pathname && r.request().method() === method, { timeout: 30_000 });
  void pending.catch(() => {});
  await action();
  const response = await pending;
  const body = await response.json();
  expect(response.ok(), JSON.stringify(body)).toBe(true);
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.data;
}

export async function quantityAt(productId: string, warehouseId: string, locationCode?: string) {
  const [row] = await databaseRows("SELECT COALESCE(sum(s.quantity),0)::float8 AS quantity FROM stock_summary s JOIN locations l USING(location_id) WHERE s.product_id=$1 AND s.warehouse_id=$2 AND ($3::text IS NULL OR l.location_code=$3)", [productId, warehouseId, locationCode ?? null]);
  return row.quantity as number;
}

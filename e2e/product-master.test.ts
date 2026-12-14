import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures";
import { databaseRows, login, mutate } from "./helpers";

test("admin adds a catalog product without stock and sees it after reloading", async ({ page }) => {
  const sku = `E2E-MASTER-${randomUUID().slice(0, 8)}`;
  await page.goto("/products");
  await page.getByRole("button", { name: "เพิ่มสินค้าในทะเบียน", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "เพิ่มสินค้าในทะเบียน", exact: true });
  await dialog.getByLabel("รหัสสินค้า (SKU)", { exact: false }).fill(sku);
  await dialog.getByLabel("ชื่อสินค้า", { exact: false }).fill(`สินค้า ${sku}`);
  await dialog.getByLabel("หมวดหมู่", { exact: false }).fill("หมวดใหม่");
  await dialog.getByLabel("จำนวนแจ้งเตือนขั้นต่ำ", { exact: true }).fill("5");
  await mutate(page, "/api/products/master", () => dialog.getByRole("button", { name: "บันทึกสินค้าในทะเบียน", exact: true }).click());
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: `เพิ่มสินค้า ${sku} ในทะเบียนแล้ว` })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: sku })).toHaveCount(1);
  const [saved] = await databaseRows("SELECT * FROM products WHERE sku=$1", [sku]);
  expect(saved.product_name).toBe(`สินค้า ${sku}`);
  expect(Number(saved.minimum_stock)).toBe(5);
  expect(await databaseRows("SELECT product_id FROM stock_summary WHERE product_id=$1", [saved.product_id])).toHaveLength(0);
  expect(await databaseRows("SELECT product_id FROM stock_movements WHERE product_id=$1", [saved.product_id])).toHaveLength(0);
  await page.reload();
  await page.getByPlaceholder("ค้นหารหัสสินค้า บาร์โค้ด หรือชื่อสินค้า", { exact: true }).fill(sku);
  await expect(page.getByRole("row").filter({ hasText: sku })).toHaveCount(1);
  await page.getByRole("button", { name: "เพิ่มสินค้าในทะเบียน", exact: true }).click();
  await dialog.getByLabel("รหัสสินค้า (SKU)", { exact: false }).fill(sku);
  await dialog.getByLabel("ชื่อสินค้า", { exact: false }).fill("สินค้าซ้ำ");
  await dialog.getByLabel("หมวดหมู่", { exact: false }).fill("ทดสอบ");
  await dialog.getByRole("button", { name: "บันทึกสินค้าในทะเบียน", exact: true }).click();
  await expect(dialog).toContainText("รหัสสินค้า (SKU) นี้มีในทะเบียนแล้ว");
  expect(await databaseRows("SELECT product_id FROM products WHERE sku=$1", [sku])).toHaveLength(1);
});

test("staff cannot see the catalog-add button or call its API", async ({ page }) => {
  await login(page, "staff");
  await page.goto("/products");
  await expect(page.getByRole("button", { name: "เพิ่มสินค้าใหม่", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "เพิ่มสินค้าในทะเบียน", exact: true })).toHaveCount(0);
  const response = await page.evaluate(async () => {
    const result = await fetch("/api/products/master", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku: "E2E-DENIED", product_name: "Denied", category: "test" }),
    });
    return result.status;
  });
  expect(response).toBe(403);
  expect(await databaseRows("SELECT product_id FROM products WHERE sku='E2E-DENIED'")).toHaveLength(0);
});

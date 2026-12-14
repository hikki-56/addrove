import { test, expect } from "./fixtures";
import { createStockFixture, databaseRows, mutate, quantityAt } from "./helpers";

test("scan an office product, select a shelf and persist the location", async ({ page }) => {
  const item = await createStockFixture("OFFICE-LOCATION");
  await databaseRows("INSERT INTO planned_locations(warehouse_id,warehouse_prefix,block_number,rack_side,shelf_level) VALUES('wh-06','K6',22,'A',1),('wh-06','K6',22,'A',2),('wh-06','K6',22,'A',3),('wh-01','K1',22,'A',1)");
  await databaseRows("INSERT INTO locations(location_id,warehouse_id,location_code,active) VALUES('loc-k6-closed','wh-06','K6-22-AL3',false)");
  await databaseRows("INSERT INTO stock_summary(product_id,warehouse_id,location_id,quantity,opening_quantity) VALUES($1,'wh-06','loc-e2e-office',3,3)", [item.id]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/products/office");
  await page.getByRole("button", { name: "ระบุตำแหน่งสินค้า" }).click();
  const scan = page.getByLabel("สแกนบาร์โค้ดสินค้า", { exact: true });
  const dialog = page.getByRole("dialog", { name: "ระบุตำแหน่งสินค้า" });
  for (const [width, height] of [[320, 568], [390, 844], [667, 290], [390, 400]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => dialog.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return [Math.round(rect.left), Math.round(rect.right), Math.round(rect.bottom)];
    })).toEqual([0, width, height]);
    await expect(dialog.getByRole("button", { name: "เปิดกล้องสแกน" })).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await scan.fill("0000000000000");
  await scan.press("Enter");
  await expect(dialog.getByLabel("ชื่อสินค้า", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "สแกนใหม่" }).click();
  await scan.fill(item.barcode);
  await scan.press("Enter");
  const target = page.getByLabel("ตำแหน่งปลายทาง");
  await expect(target.getByRole("option", { name: "K6-22-AL2", exact: true })).toHaveCount(1);
  await expect(target.getByRole("option", { name: /^(OFFICE|K1-22-AL1|K6-22-AL3)$/ })).toHaveCount(0);
  await target.selectOption({ label: "K6-22-AL1" });
  expect(await databaseRows("SELECT location_code FROM locations WHERE location_code='K6-22-AL1'")).toHaveLength(0);
  await page.getByLabel("จำนวน (ชิ้น)").fill("1.5");
  await page.setViewportSize({ width: 320, height: 300 });
  await dialog.getByRole("button", { name: "บันทึกตำแหน่ง" }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole("button", { name: "บันทึกตำแหน่ง" })).toBeInViewport({ ratio: 1 });
  await mutate(page, "/api/office", () => page.getByRole("button", { name: "บันทึกตำแหน่ง" }).click(), "PATCH");
  await expect(page.getByRole("status").filter({ hasText: "K6-22-AL1" })).toBeVisible();
  expect(await quantityAt(item.id, "wh-06", "K6-22-AL1")).toBe(1.5);
  expect(await databaseRows("SELECT location_code FROM locations WHERE location_code='K6-22-AL2'")).toHaveLength(0);
  expect(await quantityAt(item.id, "wh-06")).toBe(3);
  await page.reload();
  await page.getByRole("button", { name: "ระบุตำแหน่งสินค้า" }).click();
  await scan.fill(item.barcode);
  await scan.press("Enter");
  const source = page.getByLabel("สินค้าที่สแกนและตำแหน่งปัจจุบัน");
  await expect(source).toHaveValue("");
  await source.selectOption({ label: `${item.sku} · K6-22-AL1 · 1.5 ชิ้น` });
  await expect(target.getByRole("option", { name: "K6-22-AL1" })).toHaveCount(0);
});

test("a first office scan posts one unit and lets the employee shelve it immediately", async ({ page }) => {
  const item = await createStockFixture("OFFICE-SCAN");
  await page.goto("/products/office");
  await page.getByRole("button", { name: "ระบุตำแหน่งสินค้า" }).click();
  const dialog = page.getByRole("dialog", { name: "ระบุตำแหน่งสินค้า" });
  const scan = dialog.getByLabel("สแกนบาร์โค้ดสินค้า", { exact: true });
  await scan.fill(item.barcode);
  await mutate(page, "/api/office", () => scan.press("Enter"), "PUT");
  await expect(dialog.getByRole("status")).toContainText("เข้าออฟฟิศแล้ว 1 ชิ้น");
  const repeatedScan = await page.request.put("/api/office", {
    data: { barcode: item.barcode, idempotency_key: "560ceb35-d10e-4558-9434-1e9c568510f3" },
  });
  expect(repeatedScan.ok()).toBe(true);
  expect((await repeatedScan.json()).data.status).toBe("exists");
  expect(await quantityAt(item.id, "wh-06")).toBe(1);
  expect(await quantityAt(item.id, "wh-01")).toBe(30);
  await dialog.getByLabel("ตำแหน่งปลายทาง").selectOption({ label: "K6-1-AL1" });
  await mutate(page, "/api/office", () => dialog.getByRole("button", { name: "บันทึกตำแหน่ง" }).click(), "PATCH");
  expect(await quantityAt(item.id, "wh-06", "K6-1-AL1")).toBe(1);
  await page.reload();
  await page.getByRole("button", { name: "ระบุตำแหน่งสินค้า" }).click();
  await scan.fill(item.barcode);
  await scan.press("Enter");
  await expect(dialog.getByText(/ตำแหน่งปัจจุบัน K6-1-AL1/)).toBeVisible();
  expect(await quantityAt(item.id, "wh-06")).toBe(1);

  await dialog.getByRole("button", { name: "สแกนใหม่" }).click();
  await scan.fill("01234567");
  await scan.press("Enter");
  await expect(dialog.getByLabel("รหัสสินค้า (SKU)")).toHaveValue("01234567");
  await dialog.getByLabel("ชื่อสินค้า", { exact: true }).fill("สินค้าออฟฟิศใหม่");
  await mutate(page, "/api/office", () => dialog.getByRole("button", { name: "เพิ่มเข้าออฟฟิศ 1 ชิ้น" }).click(), "PUT");
  await expect(dialog.getByRole("status")).toContainText("เพิ่ม สินค้าออฟฟิศใหม่");
  expect(await quantityAt("prod-01234567", "wh-06")).toBe(1);
});

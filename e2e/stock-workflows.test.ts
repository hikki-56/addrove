import { test, expect } from "./fixtures";
import { createStockFixture, databaseRows, mutate, quantityAt } from "./helpers";

test("move stock between locations through scanner steps preserves the warehouse total", async ({ page }) => {
  const item = await createStockFixture("MOVE");
  const loaded = page.waitForResponse(r => new URL(r.url()).pathname === "/api/products" && r.url().includes("warehouse_id=wh-01"));
  await page.goto("/movements/move?warehouse_id=wh-01"); await loaded;
  const scan = page.getByPlaceholder("สแกนบาร์โค้ดสินค้า...", { exact: true });
  await scan.fill(item.barcode); await scan.press("Enter");
  await expect(page.locator("main")).toContainText(item.sku);
  await page.getByPlaceholder("ระบุจำนวน...").fill("5");
  await page.getByRole("button", { name: "ถัดไป: สแกนตำแหน่งปลายทาง", exact: true }).click();
  const destination = page.getByPlaceholder("สแกน QR Code / บาร์โค้ด ตำแหน่งปลายทาง...", { exact: true });
  await destination.fill("A2"); await destination.press("Enter");
  await expect(page.locator("main")).toContainText("A2");
  await mutate(page, "/api/movements/move", () => page.locator("#move-submit").click());
  expect(await quantityAt(item.id, "wh-01", "A1")).toBe(25);
  expect(await quantityAt(item.id, "wh-01", "A2")).toBe(5);
  expect(await quantityAt(item.id, "wh-01")).toBe(30);
  expect((await databaseRows("SELECT qty_change::float8 AS qty FROM stock_movements WHERE product_id=$1 ORDER BY qty_change", [item.id])).map(r => r.qty)).toEqual([-5, 5]);
});

test("transfer creation, barcode confirmation, submission and approval move stock exactly once", async ({ page }) => {
  const item = await createStockFixture("TRANSFER");
  await page.goto("/movements/transfer?warehouse_id=wh-01");
  await page.getByRole("button", { name: "สร้างใบเบิกสินค้า", exact: true }).click();
  await page.locator("#transfer-from-wh").selectOption("wh-01");
  await page.locator("#transfer-to-wh").selectOption("wh-02");
  await page.getByPlaceholder("ค้นหาสินค้า / SKU / บาร์โค้ด", { exact: true }).fill(item.sku);
  await page.getByRole("button").filter({ hasText: item.sku }).click();
  await page.locator('input[inputmode="numeric"]').fill("4");
  await mutate(page, "/api/movements/transfer", () => page.getByRole("button", { name: /^สร้างรายการเบิกสินค้า \(/ }).click());
  const [doc] = await databaseRows("SELECT document_id,document_no FROM documents WHERE document_type='TRANSFER' AND note LIKE $1", [`%${item.id}%`]);
  expect(doc).toBeTruthy();
  expect(await quantityAt(item.id, "wh-01")).toBe(30);
  await page.getByRole("button", { name: /^รายการที่ต้องไปเบิก/ }).click();
  await page.getByRole("button", { name: "เริ่มเบิกสินค้า / สแกน", exact: true }).click();
  const scan = page.locator("#staff-scan-product");
  await scan.fill(item.barcode); await scan.press("Enter");
  const target = page.locator("#staff-scan-dest-location");
  await target.fill("B1");
  const submit = page.getByRole("button", { name: "ยืนยันส่งเบิก", exact: true });
  // The scanner briefly ignores input while switching steps; retry until the
  // destination is acknowledged instead of sleeping or bypassing its guard.
  await expect(async () => {
    if (await submit.isVisible()) return;
    await target.press("Enter");
    await expect(submit).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await mutate(page, `/api/movements/transfer/${doc.document_id}/submit`, () => submit.click());
  // Submission is awaiting approval; posting stock belongs to the approver.
  expect(await quantityAt(item.id, "wh-01")).toBe(30);
  await page.goto("/movements/transfer?warehouse_id=wh-01");
  await page.getByRole("button", { name: /^รออนุมัติ/ }).click();
  await page.getByRole("button", { name: "อนุมัติการเบิก", exact: true }).click();
  await mutate(page, `/api/movements/transfer/${doc.document_id}/approve`, () => page.getByRole("dialog", { name: "อนุมัติใบเบิกสินค้า?" }).getByRole("button", { name: "อนุมัติการเบิก", exact: true }).click());
  expect(await quantityAt(item.id, "wh-01")).toBe(26);
  expect(await quantityAt(item.id, "wh-02", "B1")).toBe(4);
  const retry = await page.request.post(`/api/movements/transfer/${doc.document_id}/approve`, { data: {} });
  expect(retry.status()).toBe(200);
  expect((await retry.json()).success).toBe(true);
  expect(await quantityAt(item.id, "wh-01")).toBe(26);
  expect(await quantityAt(item.id, "wh-02")).toBe(4);
  expect(await databaseRows("SELECT movement_id FROM stock_movements WHERE product_id=$1", [item.id])).toHaveLength(2);
  await page.goto("/movements/transfer/history");
  await expect(page.locator("main")).toContainText(doc.document_no);
});

test("office transfer form posts stock to the selected office location and history", async ({ page }) => {
  const item = await createStockFixture("OFFICE");
  await page.goto("/outbound/office");
  await page.locator("#office-source").selectOption("wh-01");
  await page.getByRole("searchbox", { name: "ค้นหาสินค้า / รหัส / บาร์โค้ด", exact: true }).fill(item.sku);
  await page.getByRole("button").filter({ hasText: item.sku }).click();
  await page.getByRole("spinbutton", { name: "จำนวนที่เบิก", exact: true }).fill("4");
  await page.getByLabel("ตำแหน่งออฟฟิศ", { exact: true }).filter({ visible: true }).fill("OFFICE");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  await mutate(page, "/api/office", () => page.getByRole("button", { name: /^ยืนยันเบิก/ }).click());
  expect(await quantityAt(item.id, "wh-01")).toBe(26);
  expect(await quantityAt(item.id, "wh-06", "OFFICE")).toBe(4);
  await page.getByRole("tab", { name: "ประวัติ", exact: true }).click();
  await expect(page.locator("main")).toContainText(item.sku);
  await page.goto("/products/office");
  await expect(page.locator("main")).toContainText(item.sku);
});

test("headquarters stock cut posts the selected products, quantities and note together", async ({ page }) => {
  const first = await createStockFixture("HQ-CUT-A");
  const second = await createStockFixture("HQ-CUT-B");
  for (const item of [first, second]) {
    await databaseRows("INSERT INTO stock_summary(product_id,warehouse_id,location_id,quantity,opening_quantity) VALUES($1,'wh-06','loc-e2e-office',5,5)", [item.id]);
  }
  await page.goto("/office-stock-cuts");
  for (const [item, quantity] of [[first, "2"], [second, "3"]] as const) {
    await page.getByRole("button", { name: `เพิ่ม ${item.name} ${item.barcode}` }).click();
    await page.getByRole("spinbutton", { name: `จำนวน ${item.name}` }).fill(quantity);
  }
  await page.getByLabel("หมายเหตุ (ถ้ามี)").fill("แจกตัวอย่าง");
  const doc = await mutate(page, "/api/office/stock-cuts", () => page.getByRole("button", { name: "ยืนยันตัดสต็อก" }).click());
  await expect(page.getByRole("status").filter({ hasText: doc.document_no })).toBeVisible();
  expect(doc.note).toBe("แจกตัวอย่าง");
  expect(await quantityAt(first.id, "wh-06")).toBe(3);
  expect(await quantityAt(second.id, "wh-06")).toBe(2);
  expect(await quantityAt(first.id, "wh-01")).toBe(30);
});

test("temporary stock cut requires a reason and records the exact reduction", async ({ page }) => {
  const item = await createStockFixture("CUT", "wh-02");
  await page.goto("/temporary-stock-cuts");
  await page.getByPlaceholder("ค้นหาชื่อสินค้า / รหัสสินค้า / บาร์โค้ด", { exact: true }).fill(item.sku);
  await page.getByRole("button").filter({ hasText: item.sku }).click();
  const dialog = page.getByRole("dialog", { name: "ตัดสต็อกชั่วคราว", exact: true });
  await dialog.getByRole("button", { name: /ลดเพราะสินค้าเสียหาย/ }).click();
  await dialog.locator("#cut-qty").fill("3");
  await dialog.getByRole("button", { name: "เพิ่มรายการ", exact: true }).click();
  expect(await quantityAt(item.id, "wh-02")).toBe(30);
  await page.getByRole("button", { name: "ยืนยันตัดสต็อก", exact: true }).click();
  await mutate(page, "/api/temporary-stock-cuts", () => page.getByRole("dialog", { name: "ยืนยันการตัดสต็อก" }).getByRole("button", { name: /^ยืนยันทั้งหมด/ }).click());
  expect(await quantityAt(item.id, "wh-02")).toBe(27);
  const [movement] = await databaseRows("SELECT qty_change::float8 AS qty FROM stock_movements WHERE product_id=$1", [item.id]);
  expect(movement.qty).toBe(-3);
});

test("location assignment remains pending until approval then sets the requested physical counts", async ({ page }) => {
  const item = await createStockFixture("ASSIGN");
  const productsLoaded = page.waitForResponse(r => new URL(r.url()).pathname === "/api/products" && r.url().includes("warehouse_id=wh-01"));
  await page.goto("/movements/assign-location?warehouse_id=wh-01");
  await (await productsLoaded).finished();
  const scan = page.getByPlaceholder("สแกนบาร์โค้ดสินค้า...", { exact: true });
  await scan.fill(item.barcode); await scan.press("Enter");
  await page.getByPlaceholder("สแกน / พิมพ์ตำแหน่ง...", { exact: true }).fill("A2");
  await page.getByPlaceholder("จำนวนกล่อง", { exact: true }).fill("9");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  await mutate(page, "/api/movements/assign-location", () => page.getByRole("button", { name: "ส่งขออนุมัติ", exact: true }).click());
  expect(await quantityAt(item.id, "wh-01")).toBe(30);
  const [request] = await databaseRows("SELECT batch_id FROM location_assign_requests WHERE product_id=$1 LIMIT 1", [item.id]);
  await page.goto("/movements/assign-location/requests");
  const row = page.getByRole("row").filter({ hasText: item.sku });
  await row.getByRole("button", { name: "อนุมัติ", exact: true }).click();
  await mutate(page, `/api/movements/assign-location/requests/batch/${request.batch_id}/approve`, () => page.getByRole("dialog", { name: "อนุมัติการระบุตำแหน่ง?" }).getByRole("button", { name: "ยืนยันอนุมัติ", exact: true }).click());
  expect(await quantityAt(item.id, "wh-01", "A1")).toBe(0);
  expect(await quantityAt(item.id, "wh-01", "A2")).toBe(9);
});

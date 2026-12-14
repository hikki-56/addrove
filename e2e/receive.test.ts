import { expect, test } from "@playwright/test";
import { databaseRows, login, stockQuantity } from "./helpers";
import { product } from "./settings.mjs";

test("viewer cannot receive stock or read a warehouse outside their access", async ({ page }) => {
  await login(page, "viewer");
  const before = await stockQuantity();
  const response = await page.request.post("/api/movements/receive", { data: {
    warehouse_id: "wh-01", document_date: new Date().toISOString().slice(0, 10), idempotency_key: "e2e-viewer-denied",
    lines: [{ product_id: product.id, location_id: "A1", qty: 5 }],
  } });
  expect(response.status()).toBe(403);
  expect((await page.request.get("/api/stock?warehouse_id=wh-02")).status()).toBe(403);
  expect(await stockQuantity()).toBe(before);
  expect(await databaseRows("SELECT document_id FROM documents WHERE created_by='usr-e2e-viewer'")).toHaveLength(0);
});

test("receive through the UI stays pending, then admin approval posts stock exactly once", async ({ page }) => {
  await login(page);
  const before = await stockQuantity();
  const dataLoaded = page.waitForResponse(r => r.url().includes("/api/products?warehouse_id=wh-01") && r.ok());
  await page.goto("/movements/receive?warehouse_id=wh-01");
  await dataLoaded;
  const scan = page.getByPlaceholder("สแกนบาร์โค้ดสินค้า / ตำแหน่ง / โกดัง…", { exact: true });
  await scan.fill(product.barcode);
  await scan.press("Enter");
  await expect(page.getByRole("button", { name: `รายการที่ 1 ${product.name}`, exact: true })).toBeVisible();
  const location = page.getByRole("textbox", { name: "สแกนบาร์โค้ดตำแหน่งที่ 1", exact: true });
  await location.fill("A1");
  await location.press("Enter");
  await page.getByRole("spinbutton", { name: "จำนวนของตำแหน่งที่ 1", exact: true }).fill("10");
  await page.getByRole("button", { name: "ยืนยันรายการนี้", exact: true }).click();
  await page.getByRole("button", { name: "บันทึกรับสินค้า 10 ชิ้น", exact: true }).filter({ visible: true }).click();
  const dialog = page.getByRole("dialog", { name: "ยืนยันการรับสินค้าเข้า", exact: true });
  await expect(dialog).toContainText(product.name);
  const receiveResponse = page.waitForResponse(r => r.url().endsWith("/api/movements/receive") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "ยืนยันและสร้างเอกสาร", exact: true }).click();
  const response = await receiveResponse;
  expect(response.status()).toBe(201);
  const { data: document } = await response.json();
  await expect(page.getByRole("heading", { name: "ส่งรายการรับสินค้าแล้ว" })).toBeVisible();
  await expect(page.getByText("รออนุมัติ — ยังไม่เพิ่มสต็อก", { exact: true })).toBeVisible();
  expect(await stockQuantity()).toBe(before);
  const [pending] = await databaseRows("SELECT status FROM documents WHERE document_id=$1", [document.document_id]);
  expect(pending.status).toBe("PENDING");

  await page.goto("/approvals");
  const row = page.getByRole("row").filter({ hasText: document.document_no });
  await row.getByRole("button", { name: "ตรวจสอบ", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "อนุมัติ", exact: true }).click();
  const approvalResponse = page.waitForResponse(r => r.url().endsWith(`/api/approvals/${document.document_id}/approve`) && r.request().method() === "POST");
  await page.getByRole("alertdialog").getByRole("button", { name: "ยืนยันอนุมัติ", exact: true }).click();
  expect((await approvalResponse).ok()).toBe(true);
  await expect.poll(stockQuantity).toBe(before + 10);
  const [approved] = await databaseRows("SELECT status FROM documents WHERE document_id=$1", [document.document_id]);
  expect(approved.status).toBe("POSTED");
  const movements = await databaseRows("SELECT qty_change FROM stock_movements WHERE document_id=$1 AND product_id=$2", [document.document_id, product.id]);
  expect(movements.map(r => Number(r.qty_change))).toEqual([10]);
  // A retry from a second tab must never post the receipt again.
  const retry = await page.request.post(`/api/approvals/${document.document_id}/approve`, { data: {} });
  expect(retry.status()).toBe(409);
  expect((await retry.json()).message).toBe("เอกสารนี้ถูกอนุมัติไปแล้ว");
  expect(await stockQuantity()).toBe(before + 10);
  expect(await databaseRows("SELECT movement_id FROM stock_movements WHERE document_id=$1", [document.document_id])).toHaveLength(1);
});

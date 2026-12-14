import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures";
import { createStockFixture, databaseRows, login, mutate, quantityAt } from "./helpers";

test("import Express file, pick its Q box, pack, print label and load a closed shipment", async ({ page }) => {
  test.setTimeout(240_000);
  page.on("dialog", dialog => void dialog.accept());
  const item = await createStockFixture("SHIP");
  const billNo = `IV-E2E-${randomUUID().slice(0, 8)}`;
  const csv = `Bill,SKU,Qty,Name,Location,Customer,Date\n${billNo},${item.sku},2,${item.name},A1,E2E Customer,${new Date().toISOString().slice(0, 10)}\n`;
  await page.goto("/outbound/upload");
  await mutate(page, "/api/outbound/import", () => page.locator('input[type="file"]').setInputFiles({ name: "e2e-bill.csv", mimeType: "text/csv", buffer: Buffer.from(csv) }));
  const mapping = page.locator("main select");
  for (const [index, value] of ["Bill", "SKU", "Qty", "Name", "Location", "Customer", "Date"].entries()) {
    await mapping.nth(index + 1).selectOption(value);
  }
  await mutate(page, "/api/outbound/import", () => page.getByRole("button", { name: "ตรวจสอบตัวอย่างบิล →", exact: true }).click());
  await expect(page.locator("main")).toContainText(billNo);
  const imported = await mutate(page, "/api/outbound/import", () => page.getByRole("button", { name: "ยืนยันนำเข้า", exact: true }).click());
  const [bill] = await databaseRows("SELECT document_id,document_no,note FROM documents WHERE reference_no=$1 AND document_type='OUTBOUND_ORDER'", [billNo]);
  expect(bill).toBeTruthy();
  const note = JSON.parse(bill.note);
  expect(note.items[0].qty_required).toBe(2);
  expect(note.q_assignments).toHaveLength(1);
  expect(imported).toBeTruthy();
  await page.goto(`/outbound/${bill.document_id}`);
  await mutate(page, `/api/outbound/bills/${bill.document_no}`, () => page.getByRole("button", { name: "เปิดงานหยิบ", exact: true }).click(), "PATCH");
  await page.goto("/outbound/work-orders");
  await expect(page.locator("main")).toContainText(note.q_assignments[0].q_code);

  await login(page, "packer");
  await page.goto("/outbound/pick");
  const qScan = page.getByPlaceholder("สแกน QR Code หรือพิมพ์กล่อง Q เช่น Q1, Q2…", { exact: true });
  await mutate(page, "/api/outbound/q/pick", async () => { await qScan.fill(note.q_assignments[0].q_code); await qScan.press("Enter"); });
  for (let count = 0; count < 2; count++) {
    const scan = page.getByPlaceholder("สแกนบาร์โค้ด / ค้นหาสินค้า", { exact: true });
    await mutate(page, "/api/outbound/q/pick", async () => { await scan.fill(item.barcode); await scan.press("Enter"); });
  }
  await page.getByRole("button", { name: /ยืนยัน — ไปแพ็กของใส่กล่อง/ }).click();
  await expect(page).toHaveURL(/\/outbound\/pack$/);
  await page.getByRole("button").filter({ hasText: billNo }).click();
  const boxesApi = `/api/outbound/bills/${bill.document_no}/boxes`;
  await mutate(page, boxesApi, () => page.getByRole("button", { name: "เปิดกล่องใหม่", exact: true }).click());
  const packScan = page.getByPlaceholder("สแกนสินค้าใส่กล่อง…", { exact: true });
  await mutate(page, boxesApi, async () => { await packScan.fill(item.barcode); await packScan.press("Enter"); });
  await mutate(page, boxesApi, () => page.getByRole("button", { name: "ปิดกล่อง", exact: true }).click());
  await expect(page.getByRole("button", { name: "พิมพ์", exact: true })).toBeVisible();
  await mutate(page, boxesApi, () => page.getByRole("button", { name: "พิมพ์", exact: true }).click());
  await page.getByRole("button", { name: "ปิด", exact: true }).click();
  const [box] = await databaseRows("SELECT document_id,document_no,note FROM documents WHERE document_type='OUTBOUND_BOX' AND note LIKE $1", [`%${bill.document_id}%`]);
  expect(JSON.parse(box.note).total_qty ?? JSON.parse(box.note).items.reduce((sum: number, row: { qty: number }) => sum + row.qty, 0)).toBe(2);
  expect(JSON.parse(box.note).sticker_printed_at).toBeTruthy();

  await login(page, "owner");
  await page.goto("/outbound/loading");
  await page.getByRole("button", { name: "สร้างรอบ", exact: true }).click();
  await page.getByPlaceholder("เช่น 1กข 1234", { exact: true }).fill("E2E-1234");
  await page.getByRole("button").filter({ hasText: billNo }).click();
  await mutate(page, "/api/outbound/shipments", () => page.getByRole("button", { name: "สร้างรอบรถ", exact: true }).click());
  const [shipment] = await databaseRows("SELECT document_id,document_no FROM documents WHERE document_type='SHIPMENT' AND note LIKE $1", [`%${bill.document_id}%`]);
  await page.getByRole("button").filter({ hasText: shipment.document_no }).click();
  const scanBox = page.getByPlaceholder("สแกนบาร์โค้ดกล่อง (BX-…)…", { exact: true });
  const shipmentApi = `/api/outbound/shipments/${shipment.document_no}`;
  await mutate(page, shipmentApi, async () => { await scanBox.fill(box.document_no); await scanBox.press("Enter"); });
  await mutate(page, shipmentApi, () => page.getByRole("button", { name: "ปิดรอบ — ออกรถ", exact: true }).click());
  const [closed] = await databaseRows("SELECT note FROM documents WHERE document_id=$1", [shipment.document_id]);
  expect(JSON.parse(closed.note).shipment_status).toBe("CLOSED");
  const [shipped] = await databaseRows("SELECT note FROM documents WHERE document_id=$1", [bill.document_id]);
  expect(JSON.parse(shipped.note).outbound_status).toBe("SHIPPED");
  expect(await quantityAt(item.id, "wh-01")).toBe(28);
});

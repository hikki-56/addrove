import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures";
import { createStockFixture, mutate, quantityAt } from "./helpers";

for (const type of ["receive", "transfer", "issue"] as const) {
  test(`Express ${type} status can be changed and persists after reloading without changing stock`, async ({ page }) => {
    const item = await createStockFixture(`EXP-${type}`);
    const today = new Date().toISOString().slice(0, 10);
    const post = async (url: string, data: unknown) => {
      const response = await page.request.post(url, { data });
      const json = await response.json();
      expect(response.ok(), JSON.stringify(json)).toBe(true);
      return json.data;
    };
    let document;
    if (type === "receive") {
      document = await post("/api/movements/receive", { warehouse_id: "wh-01", document_date: today, idempotency_key: randomUUID(), lines: [{ product_id: item.id, location_id: "A1", qty: 2 }] });
      await post(`/api/approvals/${document.document_id}/approve`, {});
    } else {
      document = await post("/api/movements/transfer", { product_id: item.id, sku: item.sku, barcode: item.barcode, product_name: item.name, from_warehouse_id: "wh-01", from_location_id: "A1", to_warehouse_id: "wh-02", to_location_id: "B1", qty: 2, document_date: today, idempotency_key: randomUUID() });
      await post(`/api/movements/transfer/${document.document_id}/submit`, { from_location_id: "A1", to_location_id: "B1", source_allocations: [{ location_id: "A1", qty: 2 }] });
      await post(`/api/movements/transfer/${document.document_id}/approve`, {});
    }
    const before = await quantityAt(item.id, "wh-01");
    await page.goto(`/express-import/${type}`);
    const status = type === "transfer"
      ? page.getByRole("row").filter({ hasText: document.document_no }).locator("select").filter({ has: page.locator('option[value="IMPORTED"]') }).first()
      : page.getByRole("combobox", { name: new RegExp(`สถานะ Express.*${document.document_no}`) }).first();
    await mutate(page, "/api/express-import/status", () => status.selectOption("IMPORTED"));
    await page.reload();
    await expect(status).toHaveValue("IMPORTED");
    expect(await quantityAt(item.id, "wh-01")).toBe(before);
    await mutate(page, "/api/express-import/status", () => status.selectOption("PENDING"));
    await expect(status).toHaveValue("PENDING");
  });
}

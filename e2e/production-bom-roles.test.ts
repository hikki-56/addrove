import { test, expect } from "./fixtures";
import { databaseRows, mutate } from "./helpers";

test("material classification can be saved before creating a job and remains saved when reopening", async ({ page }) => {
  const original = await databaseRows("SELECT bom_item_id,is_primary,source_cells FROM bom_formula_items WHERE bom_id='BOM-E2E'");
  try {
    await databaseRows("UPDATE bom_formula_items SET source_cells='[\"BOM-E2E\",\"E2E-RM\",\"\",\"\",\"\"]'::jsonb WHERE bom_id='BOM-E2E'");
    const openProduct = async () => {
      await page.getByRole("button", { name: "เพิ่มงานในโต๊ะ 1", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("ค้นหาสินค้าสำเร็จรูป / SKU / บาร์โค้ด", { exact: true }).fill("E2E-FG");
      await dialog.getByRole("button").filter({ hasText: "E2E-FG" }).click();
      return dialog;
    };
    await page.goto("/production");
    const dialog = await openProduct();
    const save = dialog.getByRole("button", { name: "บันทึกประเภท", exact: true });
    await expect(save).toHaveCount(0);
    const role = dialog.getByRole("combobox", { name: "หลัก / รอง E2E-RM", exact: true });
    await role.selectOption("1");
    await expect(save).toBeVisible();
    await page.route("**/api/production/boms", async route => {
      if (route.request().method() === "PATCH") {
        await route.fulfill({ status: 500, json: { success: false, message: "ทดสอบบันทึกไม่สำเร็จ" } });
      } else await route.continue();
    });
    await save.click();
    await expect(dialog).toContainText("ทดสอบบันทึกไม่สำเร็จ");
    await expect(role).toHaveValue("1");
    await expect(save).toBeEnabled();
    await page.unroute("**/api/production/boms");
    await mutate(page, "/api/production/boms", () => save.click(), "PATCH");
    await expect(dialog.getByRole("status")).toHaveText("บันทึกประเภทวัตถุดิบแล้ว");
    await expect(role).toHaveCount(0);
    await expect(save).toHaveCount(0);
    await dialog.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await page.reload();
    const reopened = await openProduct();
    await expect(reopened).toContainText("ตัวหลัก · ใช้");
    await expect(reopened.getByRole("combobox", { name: "หลัก / รอง E2E-RM", exact: true })).toHaveCount(0);
    const [saved] = await databaseRows("SELECT is_primary,source_cells FROM bom_formula_items WHERE bom_id='BOM-E2E'");
    expect(Number(saved.is_primary)).toBe(1);
    expect(saved.source_cells[4]).toBe("ตัวหลัก");
  } finally {
    for (const row of original) {
      await databaseRows("UPDATE bom_formula_items SET is_primary=$2,source_cells=$3::jsonb WHERE bom_item_id=$1", [row.bom_item_id, row.is_primary, JSON.stringify(row.source_cells)]);
    }
  }
});

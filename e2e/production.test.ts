import { test, expect } from "./fixtures";
import { databaseRows, login, mutate, quantityAt } from "./helpers";

test("production planning, dispatch, start and final report consume materials and receive finished goods", async ({ page }) => {
  test.setTimeout(150_000);
  const rawBefore = await quantityAt("prod-E2E-RM", "wh-02");
  const finishedBefore = await quantityAt("prod-E2E-FG", "wh-02");
  await page.goto("/production");
  await page.getByRole("button", { name: "เพิ่มงานในโต๊ะ 1", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("ค้นหาสินค้าสำเร็จรูป / SKU / บาร์โค้ด", { exact: true }).fill("E2E-FG");
  await dialog.getByRole("button").filter({ hasText: "E2E-FG" }).click();
  await dialog.getByLabel("เป้าหมายสินค้าดี").fill("3");
  await expect(dialog).toContainText("E2E-RM");
  const created = await mutate(page, "/api/production/jobs", () => dialog.getByRole("button", { name: "เพิ่มงาน (ฉบับร่าง)", exact: true }).click());
  const job = Array.isArray(created) ? created[0] : created.jobs?.[0] ?? created;
  const [saved] = await databaseRows("SELECT job_no,status FROM production_jobs WHERE job_no<> 'PRD-E2E-NAV' ORDER BY created_at DESC LIMIT 1");
  expect(saved.status).toBe("DRAFT");
  expect(job).toBeTruthy();
  await page.getByRole("checkbox", { name: `เลือก ${saved.job_no}`, exact: true }).check();
  await page.getByRole("button", { name: /^ยืนยันส่งงานผลิต \(/ }).click();
  await mutate(page, "/api/production/jobs/submit", () => page.getByRole("dialog").getByRole("button", { name: "ยืนยันส่งงานผลิต", exact: true }).click());
  expect(await quantityAt("prod-E2E-RM", "wh-02")).toBe(rawBefore);
  await login(page, "approver");
  await page.goto(`/production/jobs/${saved.job_no}`);
  await page.getByRole("button", { name: "เริ่มผลิต", exact: true }).click();
  await mutate(page, `/api/production/jobs/${saved.job_no}/start`, () => page.getByRole("dialog").getByRole("button", { name: "ยืนยันเริ่มผลิต", exact: true }).click());
  await page.getByRole("button", { name: "รายงานผลผลิต", exact: true }).click();
  const report = page.getByRole("dialog", { name: "รายงานผลผลิต", exact: true });
  await report.getByRole("spinbutton", { name: /^ผลิตได้ \(ดี\)/ }).fill("3");
  await report.getByRole("spinbutton", { name: /^เสีย\s+ชิ้น$/ }).fill("0");
  await report.getByRole("button", { name: "จบงานนี้", exact: true }).click();
  await report.getByRole("combobox", { name: /^เก็บสินค้าไว้ที่/ }).selectOption("loc-e2e-b2");
  await expect(report.getByRole("spinbutton", { name: "ใช้ผลิต E2E-RM", exact: true })).toHaveValue("6");
  await mutate(page, `/api/production/jobs/${saved.job_no}/report`, () => report.getByRole("button", { name: /^บันทึกและจบงาน/ }).click());
  expect(await quantityAt("prod-E2E-RM", "wh-02")).toBe(rawBefore - 6);
  expect(await quantityAt("prod-E2E-FG", "wh-02", "B2")).toBe(finishedBefore + 3);
  expect((await databaseRows("SELECT status FROM production_jobs WHERE job_no=$1", [saved.job_no]))[0].status).toBe("COMPLETED");
  expect(await databaseRows("SELECT report_id FROM production_reports WHERE job_no=$1", [saved.job_no])).toHaveLength(1);
  await login(page, "owner");
  await page.goto("/production/summary");
  await expect(page.locator("main")).toContainText("E2E-FG");
});

test("BOM editor saves material quantity and survives reload", async ({ page }) => {
  await page.goto("/production/formula");
  await page.getByRole("button").filter({ hasText: "E2E-FG" }).click();
  const quantity = page.getByRole("textbox", { name: "จำนวนใช้", exact: true });
  await quantity.fill("3");
  await mutate(page, "/api/production/boms/editor", () => page.getByRole("button", { name: /บันทึกสูตร/ }).click(), "PATCH");
  expect(Number((await databaseRows("SELECT rm_qty_required FROM bom_formula_items WHERE bom_id='BOM-E2E'"))[0].rm_qty_required)).toBe(3);
  await page.reload();
  await page.getByRole("button").filter({ hasText: "E2E-FG" }).click();
  await expect(page.getByRole("textbox", { name: "จำนวนใช้", exact: true })).toHaveValue("3");
  // Leave the shared formula at its original value for other independent scenarios.
  await quantity.fill("2");
  await mutate(page, "/api/production/boms/editor", () => page.getByRole("button", { name: /บันทึกสูตร/ }).click(), "PATCH");
});

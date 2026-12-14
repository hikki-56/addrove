import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as XLSX from "xlsx";
import { test, expect } from "./fixtures";
import { databaseRows } from "./helpers";
import { accounts, product } from "./settings.mjs";

const endpoint = "/api/stock-counts/rounds";

test("a new counter opens the warehouse QR and counts under their own name", async ({ page, browser }) => {
  const warehouse = "wh-05";
  await page.goto("/stock-counts");
  const slot = page.getByRole("region", { name: "โกดัง5", exact: true });
  await slot.getByRole("button", { name: "แสดง QR เข้าตรวจนับ" }).click();
  const link = await slot.getByRole("link", { name: "เปิดหน้าผู้ตรวจนับ" }).getAttribute("href");
  const guest = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const counter = await guest.newPage();
    await counter.goto(link!);
    await counter.getByLabel("ชื่อผู้ตรวจนับ").fill("นิด");
    await counter.getByRole("button", { name: "เข้าตรวจนับ", exact: true }).click();
    const alert = counter.getByRole("main").getByRole("alert");
    await expect(alert).toContainText("ยังไม่เปิดรอบ");
    const started = await page.request.post(endpoint, { data: { action: "start", round: randomUUID(), warehouse } });
    expect(started.ok()).toBe(true);
    const round = (await started.json()).data.round_id;
    await counter.getByRole("button", { name: "เข้าตรวจนับ", exact: true }).click();
    await counter.locator("#count-scan").fill(product.barcode);
    await counter.locator("#count-scan").press("Enter");
    await counter.getByLabel("เลือกตำแหน่งที่ตรวจนับ").selectOption("ห้อง 1 ชั้น 1");
    await counter.getByRole("button", { name: "บันทึกการตรวจนับ" }).click();
    await expect(counter.getByRole("status")).toContainText("รวม 1");
    await expect(page.getByRole("region", { name: "ผลเทียบยอดล่าสุด" }).getByRole("row").filter({ hasText: product.sku })).toContainText("นิด");
    expect((await page.request.post(endpoint, { data: { action: "close", warehouse, round } })).ok()).toBe(true);
    await counter.locator("#count-scan").fill(product.barcode);
    await counter.locator("#count-scan").press("Enter");
    await expect(alert).toContainText("ยังไม่เปิดรอบ");
    const invalid = new URL(link!);
    invalid.searchParams.set("warehouse", "wh-03");
    await counter.goto(invalid.href);
    await expect(alert).toContainText("QR ตรวจนับไม่ถูกต้อง");
  } finally { await guest.close(); }
});

test("an admin sees a warehouse employee's saved scans across sessions", async ({ page, request }) => {
  const id = randomUUID();
  const warehouse = "wh-06";
  await databaseRows(`insert into users(user_id,full_name,email,password_hash,role,warehouse_access)
    select $1,$1,$2,password_hash,'WAREHOUSE_STAFF','["wh-06"]'::jsonb from users where user_id='usr-e2e-staff'`,
    [id, id + "@stockify.test"]);
  const login = await request.post("/api/auth/login", { data: { email: id + "@stockify.test", password: accounts.staff.password } });
  expect(login.ok()).toBe(true);
  const headers = { authorization: "Bearer " + (await login.json()).token };
  await page.goto("/stock-counts");
  await expect(page.getByRole("button", { name: "นำเข้าไฟล์เทียบยอด" })).toHaveCount(6);
  await page.getByRole("region", { name: "สำนักงานใหญ่", exact: true }).evaluate(element => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["sku,quantity\nE2E-001,2"], "office.csv", { type: "text/csv" }));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(page.getByText("กำลังใช้ office.csv")).toBeVisible();
  const post = (body: Record<string, unknown>) => request.post(endpoint, { headers, data: { ...body, warehouse } });
  expect((await post({ action: "reference", name: "replacement.csv", rows: [{row: 2, code: product.sku, quantity: 9}] })).status()).toBe(403);
  expect((await request.get(endpoint + "?live=1", { headers })).status()).toBe(403);
  const start = await post({ action: "start", round: randomUUID() });
  expect(start.ok()).toBe(true);
  const round = (await start.json()).data.round_id;
  const live = page.getByRole("region", { name: "ผลเทียบยอดล่าสุด" }).getByRole("row").filter({ hasText: "สำนักงานใหญ่" });
  for (const label of ["ขาด 1 ชิ้น", "ตรงกัน", "เกิน 1 ชิ้น"]) {
    expect((await post({ action: "scan", request: randomUUID(), product: product.id, round, shelf: "OFFICE", quantity: 1 })).ok()).toBe(true);
    await expect(live).toContainText(label);
  }
  expect((await post({ action: "close", round })).ok()).toBe(true);
  await expect(live).toHaveCount(0);
});

test("compare scans immediately against a warehouse file and keep closed rounds on their original file", async ({ page }) => {
  await page.goto("/stock-counts");
  await page.getByLabel("โกดังที่ตรวจนับ").selectOption("wh-02");
  const upload = async (name: string, body: string) => page.getByRole("region", { name: "โกดัง2", exact: true }).getByLabel("ไฟล์เทียบยอด", { exact: true })
    .setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from("รหัสสินค้า,ชั้น,จำนวน,โกดัง\n" + body) });
  await upload("reference.csv", `${product.sku},B1,2,โกดัง2\n${product.sku},,1,โกดัง2\nE2E-RM,B2,0,โกดัง2`);
  await expect(page.getByText("กำลังใช้ reference.csv")).toBeVisible();
  await page.reload();
  await expect(page.getByText("กำลังใช้ reference.csv")).toBeVisible();
  await page.getByRole("button", { name: "เริ่มรอบตรวจนับ" }).click();
  const scan = page.locator("#count-scan");
  const selectProduct = async (code = product.barcode) => {
    await scan.fill(code);
    await scan.press("Enter");
    await expect(page.getByRole("spinbutton")).toBeVisible();
  };
  await selectProduct();
  await expect(page.getByText("ในไฟล์ 3 ชิ้น")).toBeVisible();
  await scan.fill("B2");
  await expect(page.getByText("หากบันทึก")).toContainText("ขาด 2");
  await scan.press("Enter");
  const receipt = page.getByRole("status");
  await expect(receipt).toContainText("ขาด 2");
  await expect(receipt).toHaveClass(/bg-red/);
  for (const [qty, label, color] of [["1", "ขาด 1", /bg-red/], ["1", "ตรงกับไฟล์", /bg-green/], ["1", "เกิน 1", /bg-red/]] as const) {
    await selectProduct();
    await scan.fill("B1");
    await page.getByRole("spinbutton").fill(qty);
    await expect(page.getByText("หากบันทึก")).toContainText(label);
    await scan.press("Enter");
    await expect(receipt).toContainText(label);
    await expect(receipt).toHaveClass(color);
  }
  await selectProduct("E2E-FG");
  await expect(page.getByText("ไม่พบสินค้านี้ในไฟล์ของโกดัง")).toHaveClass(/bg-red/);
  await upload("wrong.csv", `${product.sku},B1,9,โกดัง1`);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("โกดังอื่น");
  await expect(page.getByText("กำลังใช้ reference.csv")).toBeVisible();
  await page.goto("/stock-counts/results");
  await expect(page.getByText("ในไฟล์ 0 · นับแล้ว — ชิ้น · ยังไม่ได้นับ")).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "จบรอบและดาวน์โหลด Excel" }).click();
  const workbook = XLSX.read(await readFile((await (await download).path())!));
  expect(XLSX.utils.sheet_to_csv(workbook.Sheets["เทียบยอด"])).toContain("เกิน 1");
  await page.goto("/stock-counts");
  await upload("next.csv", `${product.sku},B1,4,โกดัง2`);
  await expect(page.getByText("กำลังใช้ next.csv")).toBeVisible();
  await page.getByLabel("โกดังที่ตรวจนับ").selectOption("wh-04");
  await expect(page.getByRole("region", { name: "โกดัง4", exact: true }).getByText("ยังไม่มีไฟล์เทียบยอดสำหรับโกดังนี้")).toBeVisible();
  await page.goto("/stock-counts/results");
  await page.getByLabel("โกดังที่ตรวจนับ").selectOption("wh-02");
  await expect(page.getByText("เทียบกับ reference.csv")).toBeVisible();
});

test("scan a shelf to count immediately and open the exported Excel file", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/stock-counts");
  await page.getByRole("button", { name: "เริ่มรอบตรวจนับ" }).click();
  const scan = async (code: string) => {
    const input = page.locator("#count-scan");
    await input.fill(code);
    await input.press("Enter");
  };
  await scan(product.barcode);
  await expect(page.getByRole("heading", { name: "สแกนชั้นเพื่อนับ" })).toBeVisible();
  const barcode = page.getByLabel("เลขบาร์โค้ดสินค้า");
  await expect(barcode).toHaveText(product.barcode);
  await expect(page.locator("main canvas")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "ดาวน์โหลด Excel", exact: true })).toHaveCount(0);
  await scan("B1");
  await expect(page.locator("main").getByRole("alert")).toContainText("ไม่พบชั้น");
  await expect(page.getByRole("spinbutton")).toHaveValue("1");
  await page.getByRole("button", { name: "ย้อนกลับ", exact: true }).click();
  await expect(page.getByRole("heading", { name: "สแกนสินค้า" })).toBeVisible();
  await scan(product.sku);
  await expect(barcode).toHaveText(product.barcode);
  await scan("a1");
  await expect(page.getByRole("status")).toContainText("รวม 1 ชิ้น");
  await scan(product.barcode);
  await page.getByRole("spinbutton").fill("11");
  await scan("A1");
  await expect(page.getByRole("status")).toContainText("รวม 12 ชิ้น");
  await expect(page.getByRole("heading", { name: "สแกนสินค้า" })).toBeVisible();
  await expect(page.getByRole("link", { name: "ดูผลตรวจนับ" })).toHaveCount(0);
  await page.goto("/stock-counts/results");
  await expect(page.getByRole("heading", { name: "สแกนสินค้า" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "นับชั้นนี้เสร็จ" })).toHaveCount(0);
  page.once("dialog", dialog => dialog.accept());
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "จบรอบและดาวน์โหลด Excel" }).click();
  const file = await download;
  const workbook = XLSX.read(await readFile((await file.path())!));
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
  expect(rows).toHaveLength(2);
  expect(rows[0][8]).toBe("เลขบาร์โค้ด");
  expect(rows[1][8]).toBe(product.barcode);
  expect(rows[1].slice(1,7)).toEqual(["A1", product.sku, product.name, 12, "ชิ้น", accounts.owner.name]);
  await page.getByRole("link", { name: "กลับไปตรวจนับ" }).click();
  await expect(page.getByRole("button", { name: "เริ่มรอบตรวจนับ" })).toBeVisible();
});

test("warehouse 5 counts products by one of fourteen room and floor positions", async ({ page }) => {
  await page.goto("/stock-counts");
  await page.getByLabel("โกดังที่ตรวจนับ").selectOption("wh-05");
  await page.getByRole("button", { name: "เริ่มรอบตรวจนับ" }).click();
  const position = page.getByLabel("เลือกตำแหน่งที่ตรวจนับ");
  const save = page.getByRole("button", { name: "บันทึกการตรวจนับ" });
  const positions = Array.from({ length: 7 }, (_, i) => [`ห้อง ${i + 1} ชั้น 1`, `ห้อง ${i + 1} ชั้น 2`]).flat();
  for (const [place, quantity, total] of [[positions[0], 5, 5], [positions[13], 3, 3], [positions[0], 2, 7]] as const) {
    const scan = page.locator("#count-scan");
    await scan.fill(product.barcode);
    await scan.press("Enter");
    await expect(position.locator("option:enabled")).toHaveText(positions);
    await page.getByRole("spinbutton").fill(String(quantity));
    await expect(save).toBeDisabled();
    await position.selectOption(place);
    await save.click();
    await expect(page.getByRole("status")).toContainText(`${place} · รวม ${total} ชิ้น`);
  }
  await page.goto("/stock-counts/results");
  await expect(page.getByText(`${product.sku} · ${positions[0]}`, { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "ดาวน์โหลด Excel", exact: true }).click();
  const workbook = XLSX.read(await readFile((await (await download).path())!));
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["ผลตรวจนับ"], { header: 1 }).slice(1);
  expect(rows).toHaveLength(2);
  expect(rows.map(row => [row[1], row[4]])).toEqual(expect.arrayContaining([[positions[0], 7], [positions[13], 3]]));
});

test("50 counters scan concurrently, replay receipts and share one shelf", async ({ request, page }) => {
  test.setTimeout(180000);
  const warehouse = "wh-03";
  const prefix = randomUUID().slice(0,8);
  const workers = Array.from({ length: 50 }, (_, i) => `${prefix}-${i}`);
  await databaseRows(`insert into users(user_id,full_name,email,password_hash,role,warehouse_access)
    select id,id,id||'@stockify.test',u.password_hash,'WAREHOUSE_STAFF','["wh-03"]'::jsonb
    from unnest($1::text[]) id cross join users u where u.user_id='usr-e2e-staff'`, [workers]);
  await databaseRows(`insert into locations(location_id,warehouse_id,location_code)
    select 'loc-'||id,$2,id from unnest($1::text[]) id`, [[...workers, prefix], warehouse]);
  const tokens: string[] = [];
  for (let i = 0; i < workers.length; i += 5) {
    const batch = await Promise.all(workers.slice(i, i + 5).map(async id => {
      const resp = await request.post("/api/auth/login", { data: { email: id+"@stockify.test", password: accounts.staff.password } });
      expect(resp.status()).toBe(200);
      return String((await resp.json()).token);
    }));
    tokens.push(...batch);
  }
  const post = (i: number, body: Record<string, unknown>) => request.post(endpoint, {
    headers: { authorization: "Bearer "+tokens[i] }, data: { warehouse, ...body },
  });
  const starts = await Promise.all(workers.map(async (_, i) => {
    const result = await post(i, { action: "start", round: randomUUID() });
    expect(result.status()).toBe(200);
    return String((await result.json()).data.round_id);
  }));
  expect(new Set(starts).size).toBe(1);
  const round = starts[0];
  const receipts = workers.map((shelf,i) => ({ action: "scan", round, shelf, product: product.id, quantity: i,
    request: randomUUID() }));
  const startMs = Date.now();
  const saves = await Promise.all(receipts.map((body,i) => post(i,body)));
  console.log(`50 concurrent stock count saves completed in ${Date.now()-startMs} ms`);
  expect(saves.every(r => r.ok())).toBe(true);
  const retries = await Promise.all(receipts.map((body,i) => post(i,body)));
  expect(retries.every(r => r.ok())).toBe(true);
  const shared = receipts.map(body => ({ ...body, shelf: prefix, request: randomUUID(), quantity: 1 }));
  const additions = await Promise.all(shared.map((body,i) => post(i,body)));
  expect(additions.every(r => r.ok())).toBe(true);
  expect((await post(0, shared[0])).status()).toBe(200);
  const result = await request.get(endpoint, { headers: { authorization: "Bearer "+tokens[0] }, params: { warehouse, round } });
  const entries: { shelf_code: string; quantity: number; counter_name: string }[] = (await result.json()).data.entries;
  expect(entries).toHaveLength(51);
  expect(entries.find(e => e.shelf_code === prefix)?.quantity).toBe(50);
  for (const [i, shelf] of workers.entries()) expect(entries.find(e => e.shelf_code === shelf)).toMatchObject({ quantity: i, counter_name: shelf });
  expect(await databaseRows("select count(*)::int as total from stock_count_entries where round_id=$1", [round])).toEqual([{ total: 100 }]);
  await page.goto("/stock-counts/results");
  await page.getByLabel("โกดังที่ตรวจนับ").selectOption(warehouse);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "ดาวน์โหลด Excel", exact: true }).click();
  const file = await download;
  const workbook = XLSX.read(await readFile((await file.path())!));
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["ผลตรวจนับ"], { header: 1 }).slice(1);
  expect(rows).toHaveLength(51);
  for (const [i, shelf] of workers.entries()) expect(rows.find(row => row[1] === shelf)?.slice(2,7))
    .toEqual([product.sku, product.name, i, "ชิ้น", shelf]);
  expect((await post(0, { ...receipts[0], quantity: 123 })).status()).toBe(409);
  expect((await post(0, { action: "start", warehouse: "wh-02", round: randomUUID() })).status()).toBe(403);
});

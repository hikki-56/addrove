import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures";
import { databaseRows, mutate } from "./helpers";

test("create product through the form and find its persisted stock and detail", async ({ page }) => {
  const sku = `E2E-CREATE-${randomUUID().slice(0, 8)}`;
  await page.goto("/products/new");
  await page.locator("#prod-sku").fill(sku);
  await page.locator("#prod-barcode").fill("8859990000001");
  await page.locator("#prod-name").fill(`สินค้า ${sku}`);
  await page.locator("#prod-category").fill("ทดสอบ");
  await page.locator("#prod-base-unit").fill("ชิ้น");
  await page.locator("#prod-initial-qty").fill("7");
  await page.locator("#prod-min-stock").fill("2");
  const created = await mutate(page, "/api/products", () => page.getByRole("button", { name: "บันทึกสินค้าเข้าคลัง", exact: true }).click());
  const [saved] = await databaseRows("SELECT * FROM products WHERE sku=$1", [sku]);
  expect(saved.product_name).toBe(`สินค้า ${sku}`);
  expect(Number(saved.minimum_stock)).toBe(2);
  const [balance] = await databaseRows("SELECT sum(quantity)::int AS quantity FROM stock_summary WHERE product_id=$1", [saved.product_id]);
  expect(balance.quantity).toBe(7);
  expect(created).toBeTruthy();
  await page.goto(`/products/${saved.product_id}`);
  await expect(page.locator("main")).toContainText(sku);
  await expect(page.locator("main")).toContainText(`สินค้า ${sku}`);
  await page.getByRole("button", { name: "แก้ไขข้อมูล", exact: true }).click();
  await page.locator("#detail-prod-name").fill(`แก้ไข ${sku}`);
  await mutate(page, `/api/products/${saved.product_id}`, () => page.getByRole("button", { name: "บันทึกการแก้ไข", exact: true }).click(), "PATCH");
  expect((await databaseRows("SELECT product_name FROM products WHERE product_id=$1", [saved.product_id]))[0].product_name).toBe(`แก้ไข ${sku}`);
});

test("create employee, change role, and deactivate through user management", async ({ page }) => {
  page.on("dialog", dialog => void dialog.accept());
  const suffix = randomUUID().slice(0, 8), email = `new-${suffix}@stockify.test`;
  await page.goto("/users");
  await page.getByRole("button", { name: /เพิ่มพนักงาน/ }).click();
  await page.locator("#add-fullname").fill(`พนักงาน ${suffix}`);
  await page.locator("#add-email").fill(email);
  await page.locator("#add-password").fill("E2e-new-user-password!");
  await page.locator("#add-role").selectOption("VIEWER");
  await mutate(page, "/api/users", () => page.getByRole("button", { name: "บันทึกพนักงาน", exact: true }).click());
  const [user] = await databaseRows("SELECT * FROM users WHERE email=$1", [email]);
  expect(user.role).toBe("VIEWER");
  expect(user.password_hash).toMatch(/^\$2/);
  const row = page.getByRole("row").filter({ hasText: email });
  await row.getByRole("button", { name: /แก้ไข/ }).click();
  await page.locator("#edit-role").selectOption("WAREHOUSE_STAFF");
  await mutate(page, `/api/users/${user.user_id}`, () => page.getByRole("button", { name: /บันทึกการแก้ไข|บันทึกสิทธิ์/ }).click(), "PATCH");
  expect((await databaseRows("SELECT role FROM users WHERE user_id=$1", [user.user_id]))[0].role).toBe("WAREHOUSE_STAFF");
  await mutate(page, `/api/users/${user.user_id}`, () => row.getByRole("button", { name: /ปิดใช้งาน/ }).click(), "PATCH");
  expect((await databaseRows("SELECT active FROM users WHERE user_id=$1", [user.user_id]))[0].active).toBe(false);
});

test("create a warehouse location and shelf through their management forms", async ({ page }) => {
  const code = `E2E-${randomUUID().slice(0, 6).toUpperCase()}`;
  await page.goto("/locations");
  await page.getByRole("button", { name: /จัดการตำแหน่ง \(ตาราง\)/ }).click();
  await page.getByRole("button", { name: /เพิ่มตำแหน่ง/ }).click();
  await page.locator("#loc-warehouse").selectOption("wh-01");
  await page.locator("#loc-code").fill(code);
  await page.locator("#loc-name").fill(`ตำแหน่ง ${code}`);
  await mutate(page, "/api/locations", () => page.getByRole("button", { name: /บันทึกตำแหน่ง/ }).click());
  const [location] = await databaseRows("SELECT * FROM locations WHERE warehouse_id='wh-01' AND location_code=$1", [code]);
  expect(location.location_name).toBe(`ตำแหน่ง ${code}`);
  await page.getByRole("button", { name: /เพิ่มชั้นวาง/ }).click();
  await page.locator("#shelf-loc").selectOption(location.location_id);
  await page.locator("#shelf-code").fill(`${code}-S1`);
  await page.locator("#shelf-name").fill("ชั้นทดสอบใหม่");
  await mutate(page, "/api/shelves", () => page.getByRole("button", { name: /บันทึกชั้นวาง/ }).click());
  expect(await databaseRows("SELECT shelf_id FROM shelves WHERE location_id=$1 AND shelf_code=$2", [location.location_id, `${code}-S1`])).toHaveLength(1);
});

test("owner saves and restores an employee's visible menus", async ({ page }) => {
  await page.goto("/menu-settings");
  await page.getByRole("button").filter({ hasText: "E2E Viewer" }).click();
  await page.getByRole("button", { name: "เอาออกทั้งหมด", exact: true }).click();
  await page.getByRole("checkbox", { name: "สินค้าทั้งหมด", exact: true }).check();
  await mutate(page, "/api/menu-settings", () => page.getByRole("button", { name: "บันทึกเมนู", exact: true }).click(), "PATCH");
  const [saved] = await databaseRows("SELECT menu_hrefs FROM users WHERE user_id='usr-e2e-viewer'");
  expect(saved.menu_hrefs).toContain("/products");
  await page.reload();
  await page.getByRole("button").filter({ hasText: "E2E Viewer" }).click();
  await expect(page.getByRole("checkbox", { name: "สินค้าทั้งหมด", exact: true })).toBeChecked();
  await mutate(page, "/api/menu-settings", () => page.getByRole("button", { name: "คืนค่าเมนูเริ่มต้น", exact: true }).click(), "PATCH");
  expect((await databaseRows("SELECT menu_hrefs FROM users WHERE user_id='usr-e2e-viewer'"))[0].menu_hrefs).toBeNull();
});

test("warehouse QR, shelf barcodes and employee cards render printable codes", async ({ page }) => {
  for (const route of ["/warehouses/qr", "/shelves/qr", "/shelves/new-barcodes", "/users/cards"]) {
    await page.goto(route);
    await expect(page.locator("main")).toBeVisible();
    if (route === "/users/cards") await page.getByRole("checkbox", { name: "เลือก E2E Staff", exact: true }).check();
    const codes = page.locator('main canvas, main img[src^="data:image/"]');
    await expect.poll(() => codes.count()).toBeGreaterThan(0);
    await expect.poll(() => codes.evaluateAll(elements => elements.some(element => {
      if (element instanceof HTMLImageElement) return element.complete && element.naturalWidth > 20;
      if (!(element instanceof HTMLCanvasElement) || element.width < 20) return false;
      const pixels = element.getContext("2d")?.getImageData(0, 0, element.width, element.height).data;
      return pixels?.some((value, index) => index % 4 === 3 && value > 0 && pixels[index - 1] < 100) ?? false;
    }))).toBe(true);
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("main")).toBeAttached();
    await page.emulateMedia({ media: "screen" });
  }
});

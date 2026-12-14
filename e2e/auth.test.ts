import { expect, test } from "@playwright/test";
import { login } from "./helpers";
import { accounts } from "./settings.mjs";

test("anonymous users are redirected to PIN login with their warehouse preserved", async ({ page }) => {
  await page.goto("/movements/receive?warehouse_id=wh-02");
  await expect(page).toHaveURL(/\/employee-login\?/);
  const url = new URL(page.url());
  expect(url.searchParams.get("warehouse_id")).toBe("wh-02");
  expect(url.searchParams.get("callbackUrl")).toBe("/movements/receive?warehouse_id=wh-02");
  await expect(page.getByRole("heading", { name: "กรอกรหัส PIN" })).toBeVisible();
  expect((await page.request.get("/api/stock")).status()).toBe(401);
});

test("wrong credentials show an error and keep protected APIs inaccessible", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("อีเมลหรือชื่อผู้ใช้", { exact: true }).fill(accounts.admin.email);
  await page.getByLabel("รหัสผ่าน", { exact: true }).fill("incorrect-password");
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "อีเมลหรือรหัสผ่านไม่ถูกต้อง" })).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get("/api/stock")).status()).toBe(401);
});

test("admin signs in through the real form and remains signed in after reload", async ({ page }) => {
  const dashboard = page.waitForResponse(r => new URL(r.url()).pathname === "/api/dashboard" && r.request().method() === "GET");
  await login(page);
  expect((await dashboard).status()).toBe(200);
  await page.reload();
  await expect(page.locator("main")).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard(?:\?|$)/);
  expect((await page.request.get("/api/stock?warehouse_id=wh-02")).status()).toBe(200);
  expect((await page.request.get("/api/dashboard")).status()).toBe(200);
});

test("staff can sign in using the on-screen PIN keypad", async ({ page }) => {
  await page.goto("/employee-login?warehouse_id=wh-01");
  for (const digit of accounts.staff.pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await expect(page).toHaveURL(/\/dashboard\?warehouse_id=wh-01/);
  await expect(page.locator("main")).toBeVisible();
  expect((await page.request.get("/api/stock?warehouse_id=wh-02")).status()).toBe(403);
});

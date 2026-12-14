import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("all main protected data APIs reject anonymous browser requests", async ({ page }) => {
  await page.goto("/login");
  for (const endpoint of ["/api/products", "/api/warehouses", "/api/locations", "/api/stock", "/api/approvals", "/api/movements", "/api/movements/transfer", "/api/office", "/api/production/jobs", "/api/production/boms/editor", "/api/outbound/bills", "/api/outbound/work-orders", "/api/outbound/shipments", "/api/users", "/api/login-logs", "/api/menu-settings", "/api/planned-locations", "/api/express-import/receive", "/api/express-import/issue", "/api/express-import/transfer"]) {
    expect((await page.request.get(endpoint)).status(), endpoint).toBe(401);
  }
});

test("ordinary admin cannot manage the owner's exclusive BOM and menu settings", async ({ page }) => {
  await login(page, "admin");
  expect((await page.request.get("/api/menu-settings")).status()).toBe(403);
  expect((await page.request.get("/api/production/boms/editor")).status()).toBe(403);
  await page.goto("/menu-settings");
  await expect(page.locator("main")).toContainText(/ไม่มีสิทธิ์|เฉพาะ/);
  await expect(page.getByRole("button", { name: "บันทึกเมนู", exact: true })).toHaveCount(0);
});

test("viewer cannot mutate production, outbound or employee settings", async ({ page }) => {
  await login(page, "viewer");
  for (const endpoint of ["/api/production/jobs", "/api/outbound/shipments", "/api/users"]) {
    const response = await page.request.post(endpoint, { data: {} });
    expect(response.status(), endpoint).toBe(403);
  }
  expect((await page.request.get("/api/products?warehouse_id=wh-02")).status()).toBe(403);
});

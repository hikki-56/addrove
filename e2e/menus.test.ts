import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./fixtures";
import { menuCases } from "./menu-cases";

test("coverage inventory includes every dashboard page", async () => {
  const root = path.resolve("src/app/(dashboard)");
  function pages(directory: string): string[] {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      const file = path.join(directory, entry.name);
      return entry.isDirectory() ? pages(file) : entry.name === "page.tsx" ? ["/" + path.relative(root, directory).replaceAll(path.sep, "/")] : [];
    });
  }
  expect(menuCases.map(c => c.route).sort()).toEqual(pages(root).sort());
});

for (const entry of menuCases) {
  test(`menu ${entry.route} renders and loads its real data`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      if (new URL(response.url()).pathname.startsWith("/api/") && response.status() >= 500) {
        errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
      }
    });
    const url = entry.url ?? entry.route;
    const loaded = entry.api ? page.waitForResponse(r => new URL(r.url()).pathname === entry.api && r.request().method() === "GET", { timeout: 60_000 }) : undefined;
    void loaded?.catch(() => {});
    const response = await page.goto(url);
    expect(response?.ok()).toBe(true);
    await expect(page).toHaveURL(new RegExp((entry.redirect ?? url).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:\\?|$)"));
    const main = page.locator("main");
    await expect(main).toBeVisible();
    if (loaded) {
      const result = await loaded;
      expect(result.status(), await result.text()).toBe(200);
      expect((await result.json()).success).toBe(true);
    }
    await expect.poll(async () => (await main.innerText()).trim().length).toBeGreaterThan(15);
    if (entry.text) await expect(main).toContainText(entry.text);
    await expect(main).not.toContainText(/Application error|Internal Server Error|โหลดข้อมูลไม่สำเร็จ/);
    expect(errors).toEqual([]);
  });
}

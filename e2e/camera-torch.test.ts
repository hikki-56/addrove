import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { product } from "./settings.mjs";

test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["camera"],
});

type TorchHarness = {
  changes: boolean[];
  tracks: MediaStreamTrack[];
  fail: boolean;
  delay: number;
  pending: number;
};
declare global {
  interface Window { cameraTorchTest: TorchHarness }
}

async function prepareCamera(page: Page, support: boolean | null = true) {
  // Only the physical torch is simulated; the real scanner, video stream and
  // browser camera lifecycle run normally with Chromium's fake camera device.
  await page.addInitScript(({ support }) => {
    const harness: TorchHarness = { changes: [], tracks: [], fail: false, delay: 0, pending: 0 };
    window.cameraTorchTest = harness;
    const values = new WeakMap<MediaStreamTrack, boolean>();
    const capabilities = MediaStreamTrack.prototype.getCapabilities;
    const settings = MediaStreamTrack.prototype.getSettings;
    const apply = MediaStreamTrack.prototype.applyConstraints;
    const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await getMedia(constraints);
      harness.tracks.push(...stream.getVideoTracks());
      return stream;
    };
    MediaStreamTrack.prototype.getCapabilities = function () {
      const result = capabilities.call(this);
      return this.kind === "video" && support !== null ? { ...result, torch: support } : result;
    };
    MediaStreamTrack.prototype.getSettings = function () {
      return { ...settings.call(this), torch: values.get(this) ?? false };
    };
    MediaStreamTrack.prototype.applyConstraints = async function (constraints = {}) {
      const requested = constraints.advanced?.find(value => "torch" in value) as { torch?: boolean } | undefined;
      if (!requested || typeof requested.torch !== "boolean") return apply.call(this, constraints);
      harness.pending++;
      try {
        if (harness.delay) await new Promise(resolve => setTimeout(resolve, harness.delay));
        if (harness.fail || this.readyState === "ended") throw new DOMException("Torch rejected", "NotAllowedError");
        values.set(this, requested.torch);
        harness.changes.push(requested.torch);
      } finally {
        harness.pending--;
      }
    };
  }, { support });
  await page.goto("/movements/receive?warehouse_id=wh-01");
  await page.getByRole("button", { name: "เปิดกล้องสแกน", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "สแกนบาร์โค้ดสินค้า", exact: true });
  await expect(dialog.locator("video")).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(page.locator("#receive-scan-input")).not.toContainText("สแกนบาร์โค้ดสินค้า");
  return dialog;
}

test("camera torch toggles, switches off on close and starts off when reopened", async ({ page }) => {
  const dialog = await prepareCamera(page);
  await dialog.getByRole("button", { name: "เปิดแฟลช", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "ปิดแฟลช", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "ปิดแฟลช", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => window.cameraTorchTest.changes)).toEqual([true, false]);
  await dialog.getByRole("button", { name: "เปิดแฟลช", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "ปิดแฟลช", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "ปิดกล้องสแกน", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => window.cameraTorchTest.tracks.every(track => track.readyState === "ended"))).toBe(true);
  expect(await page.evaluate(() => window.cameraTorchTest.changes)).toEqual([true, false, true, false]);
  await page.getByRole("button", { name: "เปิดกล้องสแกน", exact: true }).first().click();
  await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toHaveAttribute("aria-pressed", "false");
});

for (const support of [false, null]) {
  test(`camera without torch support (${support}) keeps scanning and manual entry available`, async ({ page }) => {
    const dialog = await prepareCamera(page, support);
    await expect(dialog.getByText("กล้องนี้ไม่รองรับแฟลช", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toBeDisabled();
    await dialog.getByPlaceholder("หรือพิมพ์รหัสบาร์โค้ดตรงนี้...", { exact: true }).fill("8850000000001");
    await expect(dialog.getByRole("button", { name: "ตกลง", exact: true })).toBeEnabled();
    await expect(dialog.locator("video")).toBeVisible();
  });
}

test("a rejected torch request shows an error, preserves scanning and allows retry", async ({ page }) => {
  const dialog = await prepareCamera(page);
  await page.evaluate(() => { window.cameraTorchTest.fail = true; });
  await dialog.getByRole("button", { name: "เปิดแฟลช", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("เปลี่ยนสถานะแฟลชไม่สำเร็จ");
  await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(dialog.locator("video")).toBeVisible();
  await page.evaluate(() => { window.cameraTorchTest.fail = false; });
  await dialog.getByRole("button", { name: "เปิดแฟลช", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "ปิดแฟลช", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("closing during a torch request does not enable the light on the next camera", async ({ page }) => {
  const dialog = await prepareCamera(page);
  await page.evaluate(() => { window.cameraTorchTest.delay = 500; });
  await dialog.getByRole("button", { name: "เปิดแฟลช", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "ปิดกล้องสแกน", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.cameraTorchTest.pending)).toBe(0);
  await expect.poll(() => page.evaluate(() => window.cameraTorchTest.tracks.every(track => track.readyState === "ended"))).toBe(true);
  await page.getByRole("button", { name: "เปิดกล้องสแกน", exact: true }).first().click();
  await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "เปิดแฟลช", exact: true })).toHaveAttribute("aria-pressed", "false");
});

test("camera popup closes with Escape, releases the camera and returns to barcode entry", async ({ page }) => {
  const scanner = await prepareCamera(page);
  await page.keyboard.press("Escape");
  await expect(scanner).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => window.cameraTorchTest.tracks.every(track => track.readyState === "ended"))).toBe(true);
  const input = page.getByPlaceholder("สแกนบาร์โค้ดสินค้า / ตำแหน่ง / โกดัง…", { exact: true });
  await expect(input).toBeFocused();
  await input.fill(product.barcode);
  await input.press("Enter");
  await expect(page.getByRole("button", { name: `รายการที่ 1 ${product.name}`, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "เปิดกล้องสแกน", exact: true }).click();
  await expect(scanner.locator("video")).toBeVisible();
  await scanner.getByRole("button", { name: "ปิดกล้องสแกน", exact: true }).click();
  await page.getByRole("navigation", { name: "โหมดรับสินค้า" }).getByRole("button", { name: "รายการที่ต้องรับ" }).click();
  await expect.poll(() => page.evaluate(() => window.cameraTorchTest.tracks.every(track => track.readyState === "ended"))).toBe(true);
  await page.getByRole("navigation", { name: "โหมดรับสินค้า" }).getByRole("button", { name: "รับเข้า", exact: true }).click();
  await expect(scanner).not.toBeVisible();
});

test("camera failure appears in the popup and manual barcode entry still works", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Camera denied", "NotAllowedError"); };
  });
  await page.goto("/movements/receive?warehouse_id=wh-01");
  await page.getByRole("button", { name: "เปิดกล้องสแกน", exact: true }).click();
  const scanner = page.getByRole("dialog", { name: "สแกนบาร์โค้ดสินค้า", exact: true });
  await expect(scanner).toContainText("ไม่สามารถเปิดวิดีโอกล้องสด");
  await expect(scanner).toHaveAttribute("aria-modal", "true");
  await scanner.getByPlaceholder("หรือพิมพ์รหัสบาร์โค้ดตรงนี้...", { exact: true }).fill(product.barcode);
  await scanner.getByRole("button", { name: "ตกลง", exact: true }).click();
  await expect(page.getByRole("button", { name: `รายการที่ 1 ${product.name}`, exact: true })).toBeVisible();
  await expect(scanner).not.toBeVisible();
});

import { access, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { controlFile } from "./settings.mjs";

async function isRunning() {
  try {
    await access(controlFile);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export default async function teardown() {
  if (!await isRunning()) return;
  await writeFile(controlFile, "STOP");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!await isRunning()) return;
    await delay(100);
  }
  throw new Error("E2E app/database did not finish shutting down");
}

import { test as base, expect, type BrowserContext } from "@playwright/test";
import { login } from "./helpers";
import { baseURL } from "./settings.mjs";

type State = Awaited<ReturnType<BrowserContext["storageState"]>>;
export const test = base.extend<Record<never, never>, { ownerState: State }>({
  ownerState: [async ({ browser }, provide) => {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    await login(page, "owner");
    await provide(await context.storageState());
    await context.close();
  }, { scope: "worker" }],
  storageState: async ({ ownerState }, provide) => { await provide(ownerState); },
});
export { expect };

import path from "node:path";

// Synthetic accounts used only in the disposable, loopback-only E2E database.
export const appPort = Number(process.env.E2E_PORT || 3100);
export const databasePort = Number(process.env.E2E_DATABASE_PORT || 55439);
for (const port of [appPort, databasePort]) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("E2E ports must be integers between 1024 and 65535");
  }
}
if (appPort === databasePort) throw new Error("E2E app and database ports must differ");
export const baseURL = `http://127.0.0.1:${appPort}`;
export const databaseURL = `postgresql://postgres:postgres@127.0.0.1:${databasePort}/postgres`;
export const controlFile = path.resolve(".tmp-e2e", `runner-${appPort}.state`);
export const accounts = {
  owner: { email: "ty@stockify.com", password: "E2e-owner-only-2026!", name: "E2E Owner", role: "ADMIN" },
  approver: { email: "approver@stockify.test", password: "E2e-approver-only-2026!", name: "E2E Approver", role: "APPROVER" },
  packer: { email: "packer@stockify.test", password: "E2e-packer-only-2026!", name: "E2E Packer", role: "PACKER" },
  admin: { email: "admin@stockify.test", password: "E2e-admin-only-2026!", name: "E2E Admin" },
  viewer: { email: "viewer@stockify.test", password: "E2e-viewer-only-2026!", name: "E2E Viewer" },
  staff: { email: "staff@stockify.test", password: "E2e-staff-only-2026!", name: "E2E Staff", pin: "1357" },
};
export const product = { id: "prod-E2E-001", sku: "E2E-001", barcode: "8850000000001", name: "สินค้าทดสอบ E2E", openingQuantity: 20 };

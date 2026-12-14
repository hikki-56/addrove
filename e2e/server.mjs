import { spawn } from "node:child_process";
import { watchFile, unwatchFile } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import EmbeddedPostgres from "embedded-postgres";
import { Client } from "pg";
import { accounts, appPort, baseURL, controlFile, databasePort, databaseURL, product } from "./settings.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const databasesRoot = path.resolve(root, ".tmp-e2e/databases");
await mkdir(databasesRoot, { recursive: true });
const databaseDir = await mkdtemp(path.join(databasesRoot, "run-"));
if (!path.resolve(databaseDir).startsWith(databasesRoot + path.sep)) throw new Error("Invalid E2E database directory");
const postgres = new EmbeddedPostgres({
  databaseDir, port: databasePort, user: "postgres", password: "postgres",
  persistent: true, autoRehydrateSymlinks: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-h", "127.0.0.1", "-c", "max_connections=20", "-c", "timezone=Asia/Bangkok"],
  onLog: () => {}, onError: () => {},
});
const client = new Client({ connectionString: databaseURL });
const db = { query: (sql, values) => client.query(sql, values), exec: sql => client.query(sql) };
let app;
let stopping = false;

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  unwatchFile(controlFile);
  if (app?.pid && app.exitCode === null) {
    await new Promise(resolve => {
      app.once("exit", resolve);
      app.kill("SIGTERM");
    });
  }
  await client.end().catch(() => {});
  await postgres.stop().catch(error => console.error("[E2E] Database shutdown:", error.message));
  // Only remove the checked, newly created directory under this workspace.
  await rm(databaseDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {});
  await rm(controlFile, { force: true });
  process.exitCode = code;
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

try {
  // Windows process-tree termination does not run JavaScript signal handlers.
  // Global teardown requests a normal shutdown before Playwright kills the tree.
  await writeFile(controlFile, "RUNNING");
  watchFile(controlFile, { interval: 100, persistent: false }, () => {
    void readFile(controlFile, "utf8").then(state => {
      if (state === "STOP") return stop();
    }).catch(() => {});
  });
  await postgres.initialise();
  await postgres.start();
  await client.connect();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE stockify_app;");
  const migrations = path.join(root, "supabase/migrations");
  for (const file of (await readdir(migrations)).filter(f => f.endsWith(".sql")).sort()) {
    await db.exec(await readFile(path.join(migrations, file), "utf8"));
  }
  for (let number = 1; number <= 6; number++) {
    const suffix = String(number).padStart(2, "0");
    await db.query("INSERT INTO warehouses(warehouse_id,warehouse_code,warehouse_name) VALUES($1,$2,$3)", [
      `wh-${suffix}`, `WH${suffix}`, number === 6 ? "สำนักงานใหญ่" : `โกดัง${number}`,
    ]);
  }
  await db.query("INSERT INTO locations(location_id,warehouse_id,location_code,location_name) VALUES('loc-e2e-a1','wh-01','A1','A1'),('loc-e2e-a2','wh-01','A2','A2'),('loc-e2e-b1','wh-02','B1','B1'),('loc-e2e-b2','wh-02','B2','B2'),('loc-e2e-office','wh-06','OFFICE','OFFICE')");
  for (const [role, account] of Object.entries(accounts)) {
    await db.query("INSERT INTO users(user_id,full_name,email,password_hash,pin_hash,role,warehouse_access) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)", [
      `usr-e2e-${role}`, account.name, account.email, await bcrypt.hash(account.password, 10),
      "pin" in account ? await bcrypt.hash(account.pin, 10) : "", "role" in account ? account.role : role.toUpperCase(), JSON.stringify(["admin", "owner", "approver", "packer"].includes(role) ? ["*"] : ["wh-01"]),
    ]);
  }
  await db.query("INSERT INTO products(product_id,sku,barcode,product_name,category,base_unit,minimum_stock,units_per_carton) VALUES($1,$2,$3,$4,'ทดสอบ','ชิ้น',0,1)", [product.id, product.sku, product.barcode, product.name]);
  await db.query("INSERT INTO stock_summary(product_id,warehouse_id,location_id,quantity,opening_quantity) VALUES($1,'wh-01','loc-e2e-a1',$2,$2)", [product.id, product.openingQuantity]);
  await db.query("INSERT INTO shelves(shelf_id,location_id,shelf_code,shelf_name) VALUES('sh-e2e-a1','loc-e2e-a1','A1-S1','ชั้นทดสอบ E2E')");
  await db.query("INSERT INTO planned_locations(warehouse_id,warehouse_prefix,block_number,rack_side,shelf_level,description) VALUES('wh-06','K6',1,'A',1,'ตำแหน่งจำลอง E2E')");
  await db.query("INSERT INTO products(product_id,sku,barcode,product_name,category,base_unit,minimum_stock,units_per_carton) VALUES('prod-E2E-RM','E2E-RM','8850000000002','วัตถุดิบ E2E','วัตถุดิบ','ชิ้น',0,1),('prod-E2E-FG','E2E-FG','8850000000003','ผลผลิต E2E','สินค้าสำเร็จรูป','ชิ้น',0,1)");
  await db.query("INSERT INTO stock_summary(product_id,warehouse_id,location_id,quantity,opening_quantity) VALUES('prod-E2E-RM','wh-02','loc-e2e-b1',200,200),('prod-E2E-FG','wh-02','loc-e2e-b2',0,0)");
  await db.query("INSERT INTO bom_formulas(bom_id,fg_sku,fg_name,fg_unit,base_qty) VALUES('BOM-E2E','E2E-FG','ผลผลิต E2E','ชิ้น',1)");
  await db.query("INSERT INTO bom_formula_items(bom_id,rm_sku,rm_name,rm_qty_required,rm_unit,rm_wh,is_primary) VALUES('BOM-E2E','E2E-RM','วัตถุดิบ E2E',2,'ชิ้น','โกดัง2',1)");
  await db.query("INSERT INTO production_jobs(job_id,job_no,production_date,status,table_no,priority,product_id,sku,product_name,unit,target_qty,created_by) VALUES('job-e2e-navigation','PRD-E2E-NAV',CURRENT_DATE,'DRAFT',5,'NORMAL','prod-E2E-FG','E2E-FG','ผลผลิต E2E','ชิ้น',1,'usr-e2e-owner')");
  await db.query("INSERT INTO documents(document_id,document_no,document_type,document_date,status,created_by,note) VALUES('bill-e2e-navigation','BIL-E2E-NAV','OUTBOUND_ORDER',CURRENT_DATE,'PENDING','usr-e2e-owner',$1)", [JSON.stringify({ kind: "outbound_bill", outbound_status: "IMPORTED", express_bill_no: "E2E-NAV", warehouse_id: "wh-01", customer: "ลูกค้าทดสอบ E2E", items: [{ sku: product.sku, product_id: product.id, product_name: product.name, barcode: product.barcode, qty_required: 1, qty_picked: 0, status: "PENDING", location_id: "A1" }] })]);
  // Seeding is finished; do not leave an idle client alive during teardown.
  await client.end();
  await mkdir(path.join(root, ".tmp-e2e"), { recursive: true });
  await writeFile(path.join(root, ".tmp-e2e/tsconfig.json"), JSON.stringify({
    extends: "../tsconfig.json",
    include: ["../next-env.d.ts", "../src/**/*.ts", "../src/**/*.tsx", "../.next-e2e/types/**/*.ts", "../.next-e2e/dev/types/**/*.ts"],
  }, null, 2));
  const appOptions = {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
      STOCKIFY_E2E: "1",
      NEXT_TELEMETRY_DISABLED: "1",
      STORAGE_DRIVER: "postgres",
      STORAGE_MAINTENANCE: "0",
      DATABASE_URL: databaseURL,
      AUTH_SECRET: "e2e-only-auth-secret-000000000000000000000",
      QR_TOKEN_SECRET: "e2e-only-qr-secret-11111111111111111111111",
      AUTH_URL: baseURL,
      NEXTAUTH_URL: baseURL,
      NEXT_PUBLIC_APP_URL: baseURL,
      GOOGLE_SCRIPT_URL: "",
      GOOGLE_PRIVATE_KEY: "",
      GOOGLE_SERVICE_ACCOUNT_EMAIL: "",
      GOOGLE_CLIENT_EMAIL: "",
      GOOGLE_SHEET_ID: "e2e-not-a-real-sheet",
    },
  };
  console.log("[E2E] Disposable database seeded. Building the isolated production app.");
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "build"], appOptions);
  await new Promise((resolve, reject) => {
    app.once("error", reject);
    app.once("exit", code => code === 0 ? resolve() : reject(new Error(`E2E build failed (${code})`)));
  });
  console.log("[E2E] Starting isolated production server.");
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(appPort)], appOptions);
  app.on("error", error => { console.error(error); void stop(1); });
  app.on("exit", code => void stop(code ?? 1));
} catch (error) {
  console.error("[E2E] Setup failed:", error);
  await stop(1);
}

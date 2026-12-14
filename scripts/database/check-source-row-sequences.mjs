/**
 * Read-only (default) or --apply: resync source_row identity sequences.
 * Usage (from stockify-app with DATABASE_URL loaded):
 *   node /path/to/check-source-row-sequences.mjs
 *   node /path/to/check-source-row-sequences.mjs --apply
 * Never prints connection strings or secrets.
 */
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import pg from "pg";

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v.replace(/\\n/g, "\n");
  }
}

loadEnvFile(".env.supabase.local");
loadEnvFile(".env.local");

const TABLES = [
  "warehouses","locations","shelves","products","users","documents",
  "stock_movements","stock_summary","stock_counts","idempotency_records","audit_logs",
  "operation_journal","login_logs","bom_formulas","bom_formula_items",
  "production_jobs","production_reports","production_history","production_notifications"
];

const apply = process.argv.includes("--apply");
const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error("DATABASE_URL missing");
  process.exit(1);
}
const parsed = new URL(url);
const host = parsed.hostname;
const db = (parsed.pathname || "/").slice(1);
console.log(JSON.stringify({ mode: apply ? "APPLY" : "READ_ONLY", host, database: db, storage_driver: process.env.STORAGE_DRIVER || null }));

const require = createRequire(import.meta.url);
let ca;
try {
  // Prefer app CA when run from stockify-app cwd with built path unavailable — inline via env optional
  ca = process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n");
} catch {}

const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
const client = new pg.Client({
  connectionString: url,
  ssl: local ? undefined : { rejectUnauthorized: false }, // diagnostic only; app uses proper CA
});

await client.connect();
try {
  const out = [];
  for (const table of TABLES) {
    const seqRes = await client.query(
      `SELECT pg_get_serial_sequence($1, 'source_row') AS seq`,
      [`public.${table}`]
    );
    const seq = seqRes.rows[0]?.seq;
    if (!seq) {
      out.push({ table, error: "no_sequence" });
      continue;
    }
    const [{ max }] = (await client.query(
      `SELECT coalesce(max(source_row), 0)::bigint AS max FROM ${table}`
    )).rows;
    const [{ last_value, is_called }] = (await client.query(
      `SELECT last_value, is_called FROM ${seq}`
    )).rows;
    const nextWouldBe = is_called ? Number(last_value) + 1 : Number(last_value);
    const needed = Math.max(Number(max), 1);
    const desynced = nextWouldBe <= Number(max);
    const row = {
      table,
      max_source_row: Number(max),
      sequence: seq,
      last_value: Number(last_value),
      is_called,
      next_would_be: nextWouldBe,
      desynced,
    };
    if (apply && desynced) {
      const [{ setval }] = (await client.query(
        `SELECT setval($1::regclass, $2::bigint, true) AS setval`,
        [seq, needed]
      )).rows;
      row.applied_setval = Number(setval);
    }
    out.push(row);
  }
  const bad = out.filter((r) => r.desynced);
  console.log(JSON.stringify({ tables: out.length, desynced_count: bad.length, desynced: bad.map((r) => r.table), detail: out }, null, 2));
} finally {
  await client.end();
}

// Draft locations from the four warehouse plans supplied on 2026-11-12.
// Generates review files only; no database connection or live-location writes.
// Usage: node scripts/database/prepare-warehouse-planned-locations.mjs [output-directory]
import fs from 'node:fs';
import path from 'node:path';

const plans = [
  { number: 1, address: '58/90 และ 58/91', floors: [
    { floor: 1, blocks: [11, 12, 13, 14, 15, 16] },
    { floor: 2, blocks: [21, 22, 23, 24] },
    { floor: 3, blocks: [31, 32, 33, 34, 35, 36] },
    { floor: 4, blocks: [41, 42, 43, 44, 45, 46] },
  ] },
  { number: 2, address: '7 และ 9', floors: [
    { floor: 1, blocks: [11, 12, 13, 14, 15, 16, 17, 18] },
    { floor: 2, blocks: [21, 22, 23, 24, 25, 26, 27, 28] },
    { floor: 3, blocks: [31, 32, 33, 34, 35, 36, 37, 38] },
    { floor: 4, blocks: [41, 42, 43, 44, 45, 46, 47, 48] },
    { floor: 5, blocks: [51, 52, 53, 54, 55, 56, 57, 58] },
  ] },
  { number: 3, address: '10', floors: [
    { floor: 1, blocks: [11, 12, 13, 14] },
    { floor: 2, blocks: [21, 22, 23, 24] },
    { floor: 3, blocks: [31, 32, 33, 34] },
    { floor: 4, blocks: [41, 42, 43, 44] },
    { floor: 5, blocks: [51, 52, 53, 54] },
  ] },
  { number: 4, address: '26', floors: [
    { floor: 1, blocks: [11, 12, 13, 14] },
    { floor: 2, blocks: [21, 22, 23, 24] },
  ] },
];
const sides = [['A', 'ซ้าย'], ['B', 'ขวา'], ['C', 'กลาง']];
const blocks = plans.flatMap(plan => plan.floors.flatMap(({ floor, blocks: floorBlocks }) =>
  floorBlocks.map(block => ({ number: plan.number, floor, block }))));
const rows = blocks.flatMap(({ number, floor, block }) => sides.flatMap(([side, sideName]) =>
  [1, 2, 3].map(level => ({
    warehouse_id: `wh-0${number}`, warehouse_prefix: `K${number}`,
    building_floor: floor, block_number: block, rack_side: side,
    side_name: sideName, shelf_level: level,
    location_code: `K${number}-${block}-${side}L${level}`,
    description: `ร่างจากผังโกดัง ${number} | ชั้นอาคาร ${floor} | ล็อก ${block} | ${sideName} | ชั้นวาง L${level}`,
  }))));
const expected = { K1: 198, K2: 360, K3: 180, K4: 72 };
if (rows.length !== 810 || new Set(rows.map(row => row.location_code)).size !== 810) throw new Error('Invalid position count');
for (const [prefix, count] of Object.entries(expected)) {
  if (rows.filter(row => row.warehouse_prefix === prefix).length !== count) throw new Error(`Invalid count for ${prefix}`);
}
const output = path.resolve(process.argv[2] || 'data/location-plans/warehouses-1-4');
fs.mkdirSync(output, { recursive: true });
const columns = Object.keys(rows[0]);
const csvCell = value => `"${String(value).replaceAll('"', '""')}"`;
fs.writeFileSync(path.join(output, 'warehouse-planned-locations.csv'), '\uFEFF' + [
  columns.map(csvCell).join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(',')),
].join('\r\n') + '\r\n');
fs.writeFileSync(path.join(output, 'warehouse-planned-locations.json'), JSON.stringify(rows, null, 2) + '\n');
const sql = `-- Warehouse 1-4 draft only. Preserve office K6 and all live locations/stock.
WITH blocks(warehouse_number, building_floor, block_number) AS (VALUES
${blocks.map(row => `  (${row.number}, ${row.floor}, ${row.block})`).join(',\n')}
), sides(rack_side, side_name) AS (VALUES ('A', 'ซ้าย'), ('B', 'ขวา'), ('C', 'กลาง')),
levels(shelf_level) AS (VALUES (1), (2), (3)), inserted AS (
  INSERT INTO public.planned_locations
    (warehouse_id, warehouse_prefix, block_number, rack_side, shelf_level, description)
  SELECT 'wh-0' || warehouse_number::text, 'K' || warehouse_number::text,
    block_number, rack_side, shelf_level,
    'ร่างจากผังโกดัง ' || warehouse_number::text || ' | ชั้นอาคาร ' || building_floor::text
      || ' | ล็อก ' || block_number::text || ' | ' || side_name || ' | ชั้นวาง L' || shelf_level::text
  FROM blocks CROSS JOIN sides CROSS JOIN levels
  ON CONFLICT (warehouse_id, warehouse_prefix, block_number, rack_side, shelf_level) DO NOTHING
  RETURNING warehouse_prefix, location_code
)
SELECT warehouse_prefix, count(*) AS inserted_positions FROM inserted GROUP BY warehouse_prefix ORDER BY warehouse_prefix;
`;
fs.writeFileSync(path.join(output, 'warehouse-planned-locations.sql'), sql);
const report = plans.map(plan => ({
  warehouse_prefix: `K${plan.number}`, address: plan.address,
  blocks: plan.floors.reduce((count, floor) => count + floor.blocks.length, 0),
  positions: expected[`K${plan.number}`], floors: plan.floors,
}));
fs.writeFileSync(path.join(output, 'warehouse-location-plan.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ output, total_blocks: blocks.length, total_positions: rows.length, warehouses: report }, null, 2));

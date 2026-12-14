// Approved K5 draft: 7 rooms A-G, 2 floors, 3 locks per floor, 9 positions per lock.
// Generates files only. No database connection or stock/location activation.
// Usage: node scripts/database/prepare-k5-planned-locations.mjs [output-directory]
import fs from 'node:fs';
import path from 'node:path';

const rows = [];
const sides = [['A', 'ซ้าย'], ['B', 'ขวา'], ['C', 'กลาง']];
for (const room of 'ABCDEFG') {
  for (const floor of [1, 2]) {
    for (const lock of [1, 2, 3]) {
      for (const [side, sideName] of sides) {
        for (const level of [1, 2, 3]) {
          const block = floor * 10 + lock;
          rows.push({
            warehouse_id: 'wh-05', warehouse_prefix: `K5${room}`, room,
            building_floor: floor, block_number: block, rack_side: side,
            side_name: sideName, shelf_level: level,
            location_code: `K5${room}-${block}-${side}L${level}`,
            description: `ร่างโกดัง 5 ห้อง ${room} | ชั้นอาคาร ${floor} | ล็อก ${block} | ${sideName} | ชั้นวาง L${level}`,
          });
        }
      }
    }
  }
}
if (rows.length !== 378 || new Set(rows.map(row => row.location_code)).size !== 378) throw new Error('Invalid K5 locations');
const sql = `-- Requires planned_location_k5_rooms migration. Writes draft rows only.
WITH rooms(room) AS (VALUES ('A'),('B'),('C'),('D'),('E'),('F'),('G')),
floors(building_floor) AS (VALUES (1),(2)), locks(lock_number) AS (VALUES (1),(2),(3)),
sides(rack_side,side_name) AS (VALUES ('A','ซ้าย'),('B','ขวา'),('C','กลาง')),
levels(shelf_level) AS (VALUES (1),(2),(3)), inserted AS (
  INSERT INTO public.planned_locations
    (warehouse_id,warehouse_prefix,block_number,rack_side,shelf_level,description)
  SELECT 'wh-05','K5'||room,building_floor*10+lock_number,rack_side,shelf_level,
    'ร่างโกดัง 5 ห้อง '||room||' | ชั้นอาคาร '||building_floor::text
      ||' | ล็อก '||(building_floor*10+lock_number)::text||' | '||side_name||' | ชั้นวาง L'||shelf_level::text
  FROM rooms CROSS JOIN floors CROSS JOIN locks CROSS JOIN sides CROSS JOIN levels
  ON CONFLICT (warehouse_id,warehouse_prefix,block_number,rack_side,shelf_level) DO NOTHING
  RETURNING warehouse_prefix
)
SELECT warehouse_prefix,count(*) AS inserted_positions FROM inserted GROUP BY warehouse_prefix ORDER BY warehouse_prefix;
`;
const output = path.resolve(process.argv[2] || 'data/location-plans/k5');
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, 'k5-planned-locations.sql'), sql);
fs.writeFileSync(path.join(output, 'k5-planned-locations.json'), JSON.stringify(rows, null, 2) + '\n');
const columns = Object.keys(rows[0]);
const csvCell = value => `"${String(value).replaceAll('"', '""')}"`;
fs.writeFileSync(path.join(output, 'k5-planned-locations.csv'), '\uFEFF' + [
  columns.map(csvCell).join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(',')),
].join('\r\n') + '\r\n');
console.log(JSON.stringify({ output, rooms: 7, locks: 42, positions: rows.length }));

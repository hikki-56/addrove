// Generate a reviewable office draft from the user-supplied floor plan.
// Does not connect to a database. All generated SQL targets planned_locations only.
// Usage: node scripts/database/prepare-office-planned-locations.mjs [output-directory]
import fs from 'node:fs';
import path from 'node:path';

// Matrix rows follow the image from top to bottom, columns from left to right.
const floors = [
  { floor: 2, blocks: [[null, null, 23], [null, null, 22], [null, null, 21]] },
  { floor: 3, blocks: [[33, 36, 39], [32, 35, 38], [31, 34, 37]] },
  { floor: 4, blocks: [[43, 46, 49], [42, 45, 48], [41, 44, 47]] },
  { floor: 5, blocks: [[53, 56, 59], [52, 55, 58], [51, 54, 57]] },
];
const sides = [['A', 'ซ้าย'], ['B', 'ขวา'], ['C', 'กลาง']];
const blocks = floors.flatMap(({ floor, blocks: matrix }) => matrix.flat()
  .filter(block => block !== null).map(block => ({ floor, block })))
  .sort((a, b) => a.block - b.block);
const rows = blocks.flatMap(({ floor, block }) => sides.flatMap(([side, sideName]) => [1, 2, 3].map(level => ({
    warehouse_id: 'wh-06',
    warehouse_prefix: 'K6',
    building_floor: floor,
    block_number: block,
    rack_side: side,
    side_name: sideName,
    shelf_level: level,
    location_code: `K6-${block}-${side}L${level}`,
    description: `ร่างจากผังออฟฟิศ | ชั้นอาคาร ${floor} | ล็อก ${block} | ${sideName} | ชั้นวาง L${level}`,
  }))));

const output = path.resolve(process.argv[2] || 'data/location-plans/office');
fs.mkdirSync(output, { recursive: true });
const columns = Object.keys(rows[0]);
const csvCell = value => `"${String(value).replaceAll('"', '""')}"`;
fs.writeFileSync(path.join(output, 'office-planned-locations.csv'), '\uFEFF' + [
  columns.map(csvCell).join(','),
  ...rows.map(row => columns.map(column => csvCell(row[column])).join(',')),
].join('\r\n') + '\r\n');

const sql = `-- Draft catalogue from the office floor-plan image. No live location or stock writes.
-- Floor 1 has no numbered blocks. Building floors and shelf levels are different.
-- Replays preserve existing planned rows, including descriptions edited by users.
WITH blocks(building_floor, block_number) AS (VALUES
${blocks.map(row => `  (${row.floor}, ${row.block})`).join(',\n')}
), sides(rack_side, side_name) AS (
  VALUES ('A', 'ซ้าย'), ('B', 'ขวา'), ('C', 'กลาง')
), levels(shelf_level) AS (VALUES (1), (2), (3)), inserted AS (
  INSERT INTO public.planned_locations
    (warehouse_id, warehouse_prefix, block_number, rack_side, shelf_level, description)
  SELECT 'wh-06', 'K6', blocks.block_number, sides.rack_side, levels.shelf_level,
    'ร่างจากผังออฟฟิศ | ชั้นอาคาร ' || blocks.building_floor::text
      || ' | ล็อก ' || blocks.block_number::text || ' | ' || sides.side_name
      || ' | ชั้นวาง L' || levels.shelf_level::text
  FROM blocks CROSS JOIN sides CROSS JOIN levels
  ON CONFLICT (warehouse_id, warehouse_prefix, block_number, rack_side, shelf_level) DO NOTHING
  RETURNING location_code
)
SELECT (SELECT count(*) FROM blocks) AS blocks, 270 AS expected_positions,
  count(*) AS inserted_positions FROM inserted;
`;
fs.writeFileSync(path.join(output, 'office-planned-locations.sql'), sql);
const report = {
  source: 'User-supplied office floor plan',
  warehouse_id: 'wh-06',
  warehouse_prefix: 'K6',
  target_table: 'public.planned_locations',
  live_activation: false,
  total_blocks: blocks.length,
  total_positions: rows.length,
  floors: floors.map(({ floor, blocks: matrix }) => ({
    building_floor: floor,
    blocks: matrix.flat().filter(block => block !== null).sort((a, b) => a - b),
    positions: rows.filter(row => row.building_floor === floor).length,
  })),
};
fs.writeFileSync(path.join(output, 'office-location-plan.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, output }, null, 2));

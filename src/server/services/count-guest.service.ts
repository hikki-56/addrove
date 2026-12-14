import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { decode, encode } from "next-auth/jwt";
import { z } from "zod";
import { getQrTokenSecret } from "@/server/server-secrets";
import { query } from "@/server/repositories/postgres/database";
import { CountProblem } from "./count-problem";

const salt = "stockify-count-guest-v1";
const warehouseId = z.string().regex(/^wh-0[1-6]$/);
const guest = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(80), warehouse: warehouseId, round: z.uuid() });

export function countInvite(warehouse: string) {
  warehouseId.parse(warehouse);
  return createHmac("sha256", getQrTokenSecret()).update("stock-count-invite:" + warehouse).digest("base64url");
}

export function validCountInvite(warehouse: string, invite: string) {
  if (!warehouseId.safeParse(warehouse).success || !/^[A-Za-z0-9_-]{43}$/.test(invite)) return false;
  return timingSafeEqual(Buffer.from(countInvite(warehouse)), Buffer.from(invite));
}

async function activeRound(warehouse: string) {
  const [row] = await query<{ round_id: string }>(`select r.round_id from stock_count_rounds r
    join warehouses w using (warehouse_id) where w.active and r.warehouse_id=$1 and r.closed_at is null`, [warehouse]);
  if (!row) throw new CountProblem("โกดังนี้ยังไม่เปิดรอบตรวจนับ กรุณาติดต่อแอดมินแล้วลองอีกครั้ง");
  return row.round_id;
}

export async function joinGuestCount(warehouse: string, invite: string, name: string) {
  if (!validCountInvite(warehouse, invite)) throw new CountProblem("QR ตรวจนับไม่ถูกต้อง", 403);
  const round = await activeRound(warehouse);
  const identity = guest.parse({ id: randomUUID(), name, warehouse, round });
  const token = await encode({ token: identity, secret: getQrTokenSecret(), salt, maxAge: 24 * 60 * 60 });
  return { token, round, name: identity.name };
}

export async function currentCountGuest(token: string) {
  const payload = await decode({ token, secret: getQrTokenSecret(), salt }).catch(() => null);
  const identity = guest.safeParse(payload);
  if (!identity.success) throw new CountProblem("กรุณาใส่ชื่อเพื่อเข้าตรวจนับอีกครั้ง", 401);
  if (await activeRound(identity.data.warehouse) !== identity.data.round) throw new CountProblem("รอบตรวจนับนี้จบแล้ว");
  return identity.data;
}

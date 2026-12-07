import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getQrTokenSecret } from "@/server/server-secrets";
import { query } from "@/server/repositories/postgres/database";
import { CountProblem } from "./count-problem";

const salt = "stockify-count-guest-v1";
const warehouseId = z.string().regex(/^wh-0[1-6]$/);
const guest = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(80),
  warehouse: warehouseId,
  inviteVersion: z.number().int().default(1),
});

function inviteVersion(warehouse: string) {
  return warehouse === "wh-01" ? 2 : 1;
}

export function countInvite(warehouse: string) {
  warehouseId.parse(warehouse);
  // Invalidate the first warehouse-one label without changing the other five.
  const version = inviteVersion(warehouse);
  const scope = version === 1 ? "stock-count-invite:" : `stock-count-invite:v${version}:`;
  return createHmac("sha256", getQrTokenSecret()).update(scope + warehouse).digest("base64url");
}

export function validCountInvite(warehouse: string, invite: string) {
  if (!warehouseId.safeParse(warehouse).success || !/^[A-Za-z0-9_-]{43}$/.test(invite)) return false;
  return timingSafeEqual(Buffer.from(countInvite(warehouse)), Buffer.from(invite));
}

export async function joinGuestCount(warehouse: string, invite: string, name: string) {
  if (!validCountInvite(warehouse, invite)) throw new CountProblem("QR ตรวจนับไม่ถูกต้อง", 403);
  const [active] = await query("select 1 from warehouses where active and warehouse_id=$1", [warehouse]);
  if (!active) throw new CountProblem("โกดังนี้ยังไม่เปิดใช้งาน", 404);
  const identity = guest.parse({ id: randomUUID(), name, warehouse, inviteVersion: inviteVersion(warehouse) });
  const { encode } = await import("next-auth/jwt");
  const token = await encode({ token: identity, secret: getQrTokenSecret(), salt, maxAge: 24 * 60 * 60 });
  return { token, name: identity.name };
}

export async function currentCountGuest(token: string) {
  const { decode } = await import("next-auth/jwt");
  const payload = await decode({ token, secret: getQrTokenSecret(), salt }).catch(() => null);
  const identity = guest.safeParse(payload);
  if (!identity.success || identity.data.inviteVersion !== inviteVersion(identity.data.warehouse)) {
    throw new CountProblem("กรุณาใส่ชื่อเพื่อเข้าตรวจนับอีกครั้ง", 401);
  }
  return identity.data;
}

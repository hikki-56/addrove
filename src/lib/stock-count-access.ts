import { canManageUserMenus } from "@/lib/menu-visibility";
import type { UserRole } from "@/types/models";

export function canReviewStockCounts(email: string | null | undefined, role: UserRole): boolean {
  return canManageUserMenus(email) ||
    (role === "ADMIN" && email?.trim().toLowerCase() === "pui@stockify.com");
}

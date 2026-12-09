import React from "react";
import { canReviewStockCounts } from "@/lib/stock-count-access";
import type { UserRole } from "@/types/models";
import { canManageUserMenus, MENU_SETTINGS_HREF } from "@/lib/menu-visibility";
import { BOM_EDITOR_HREF, canEditBom } from "@/lib/bom-editor";
import { ASSIGN_LOCATION_HREF, ASSIGN_LOCATION_REQUESTS_HREF, getAssignLocationAccess } from "@/lib/assign-location";

export interface NavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
  staffIcon?: React.ReactNode;
  roles?: UserRole[];
}

// เมนูหมวด "ระบบ" แสดงเฉพาะบัญชีผู้ดูแลที่กำหนดไว้เท่านั้น
export const SYSTEM_MENU_EMAILS = ["ty@stockify.com"];
export const SYSTEM_MENU_HREFS = ["/users", "/login-logs", "/users/cards"];

// บัญชีแอดมินที่จำกัดเมนู — เห็นเฉพาะหน้าที่กำหนดเท่านั้น (จับคู่ด้วยชื่อบัญชี/อีเมล/ชื่อ-นามสกุล)
export const RESTRICTED_ADMIN_MENUS: { matchNames: string[]; hrefs: string[] }[] = [
  {
    // milk — ดูสินค้าทั้งหมด (เมนูผลิตถูกลบออกพร้อมระบบผลิต)
    matchNames: ["milk", "มิลค์"],
    hrefs: ["/products"],
  },
];

/** คืนรายการเมนูที่บัญชีนี้เห็นได้ (null = ไม่ถูกจำกัด เห็นตาม role ปกติ) */
export function getAllowedMenuHrefs(
  user?: { email?: string | null; name?: string | null } | null
): string[] | null {
  if (!user) return null;
  const email = (user.email || "").trim().toLowerCase();
  if (!email) return null;
  const localPart = email.split("@")[0];
  const name = (user.name || "").trim().toLowerCase();
  for (const rule of RESTRICTED_ADMIN_MENUS) {
    const matched = rule.matchNames.some((n) => n === localPart || n === email || n === name);
    if (matched) return rule.hrefs;
  }
  return null;
}

export function isSystemMenuUser(email?: string | null): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return SYSTEM_MENU_EMAILS.some((e) => e.toLowerCase() === normalized);
}

// ไอคอนแบบ Lucide (inline SVG — ไม่ติดตั้ง library ตามกติกา stockify-ui)
function Icon({ children, className = "w-[18px] h-[18px]" }: { children: React.ReactNode; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

export function getNavItems(role?: UserRole): NavItem[] {
  if (role === "APPROVER") {
    // Keep the existing shortcuts first for the approver.
    const hrefs = ["/production/jobs", "/movements/transfer", "/stock-counts"];
    return hrefs.flatMap(href => navItems.filter(item => item.href === href));
  }
  const isAdmin = role === "ADMIN";
  return navItems.map((item) => {
    if (!isAdmin) {
      if (item.href === "/movements/receive") return { ...item, href: "/staff/receive" };
      if (item.href === "/movements/move") return { ...item, href: "/staff/move" };
      if (item.href === "/movements/transfer") return { ...item, href: "/staff/transfer" };
    }
    return item;
  });
}

export interface MenuUser {
  email?: string | null;
  name?: string | null;
  role: UserRole;
}

/** Every menu (hrefs as this role would open them). APPROVER also gets the menus outside its default two. */
export function getAllMenuItems(role: UserRole): NavItem[] {
  const base = getNavItems(role);
  if (role !== "APPROVER") return base;
  return [...base, ...navItems.filter((item) => !base.some((b) => b.href === item.href))];
}

/** Menus shown when no explicit per-user list is saved (role defaults). */
export function getRoleMenuItems(user: MenuUser): NavItem[] {
  return getNavItems(user.role).filter((item) =>
    (!item.roles || item.roles.includes(user.role)) &&
    (!SYSTEM_MENU_HREFS.includes(item.href) || isSystemMenuUser(user.email))
  );
}

/**
 * Checkboxes in เมนูผู้ใช้: every menu for every user. Ticking a menu outside the role is an
 * explicit grant (see src/lib/menu-grants.ts). System menus stay restricted to ty@stockify.com.
 */
export function getSelectableMenuItems(user: MenuUser): NavItem[] {
  return getAllMenuItems(user.role).filter((item) =>
    !SYSTEM_MENU_HREFS.includes(item.href) || isSystemMenuUser(user.email)
  );
}

export function getVisibleNavItems(user: MenuUser, menuHrefs?: string[] | null, canManage = canManageUserMenus(user.email)): NavItem[] {
  const allowed = menuHrefs ?? getAllowedMenuHrefs(user);
  const visible = (menuHrefs ? getSelectableMenuItems(user) : getRoleMenuItems(user))
    .filter((item) => allowed === null || allowed.includes(item.href) ||
      (item.href === "/stock-counts" && canReviewStockCounts(user.email, user.role) && allowed.includes("/stock-counts/results")));
  // "ระบุตำแหน่งสินค้า" / "คำขอระบุตำแหน่ง": ค่าเริ่มต้น = พนักงานทุกคน + แอดมินเฉพาะ ty (ยืนยันผ่าน can_manage)
  // ตั้งค่าเมนูผู้ใช้ ติ๊กเพิ่มหรือเอาออกได้ทีละเมนู (ดู getAssignLocationAccess)
  const access = getAssignLocationAccess(user.role, user.email, menuHrefs ?? null, canManage);
  const assignItems: NavItem[] = [];
  if (access.assign) assignItems.push({
    href: ASSIGN_LOCATION_HREF,
    label: "ระบุตำแหน่งสินค้า",
    icon: <Icon><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></Icon>,
  });
  if (access.requests) assignItems.push({
    href: ASSIGN_LOCATION_REQUESTS_HREF,
    label: "คำขอระบุตำแหน่ง",
    icon: <Icon><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></Icon>,
  });
  if (assignItems.length) {
    const at = visible.findIndex((i) => i.href === "/movements/move" || i.href === "/staff/move");
    visible.splice(at >= 0 ? at + 1 : visible.length, 0, ...assignItems);
  }
  // "แก้ไขสูตร BOM" ผูกกับบัญชีเดียว ไม่ขึ้นกับการตั้งค่าเมนูรายผู้ใช้
  // (ต้องให้เซิร์ฟเวอร์ยืนยันบัญชีผ่าน can_manage ด้วย — ไม่เชื่อ email ฝั่ง client อย่างเดียว)
  if (canManage && canEditBom(user.email) && !visible.some((item) => item.href === BOM_EDITOR_HREF)) {
    visible.push({
      href: BOM_EDITOR_HREF,
      label: "แก้ไขสูตร BOM",
      icon: <Icon><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></Icon>,
    });
  }
  // Keep the account owner able to restore menus even when all boxes are cleared.
  if (canManage && canManageUserMenus(user.email)) {
    visible.push({
      href: MENU_SETTINGS_HREF,
      label: "ตั้งค่าเมนูผู้ใช้",
      icon: <Icon><path d="M4 7h16M4 12h16M4 17h16" /><circle cx="8" cy="7" r="2" /><circle cx="16" cy="12" r="2" /><circle cx="10" cy="17" r="2" /></Icon>,
    });
  }
  return visible;
}

export const navItems: NavItem[] = [
  {
    href: "/dashboard",
    label: "หน้าหลัก",
    icon: (
      <Icon>
        <rect width="7" height="9" x="3" y="3" rx="1" />
        <rect width="7" height="5" x="14" y="3" rx="1" />
        <rect width="7" height="9" x="14" y="12" rx="1" />
        <rect width="7" height="5" x="3" y="18" rx="1" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "VIEWER", "WAREHOUSE_STAFF", "PACKER"],
  },
  {
    href: "/stock-counts",
    label: "ตรวจนับสต็อก",
    roles: ["ADMIN", "MANAGER", "WAREHOUSE_STAFF", "STAFF", "PACKER", "APPROVER"],
    icon: <Icon><rect x="4" y="4" width="16" height="17" rx="2" /><path d="M9 3h6v3H9zM8 13l3 3 5-6" /></Icon>,
  },
  {
    href: "/movements/receive",
    label: "รับสินค้าเข้าโกดัง",
    icon: (
      <Icon>
        <path d="M16 16h6" />
        <path d="M19 13v6" />
        <path d="M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14" />
        <path d="m7.5 4.27 9 5.15" />
        <polyline points="3.29 7 12 12 20.71 7" />
        <line x1="12" x2="12" y1="22" y2="12" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "WAREHOUSE_STAFF"],
  },
  {
    href: "/movements/receive/history",
    label: "ประวัติรับสินค้าเข้าโกดัง",
    icon: (
      <Icon>
        <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
        <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
        <path d="M12 11h4" />
        <path d="M12 16h4" />
        <path d="M8 11h.01" />
        <path d="M8 16h.01" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/production",
    label: "วางแผนผลิต",
    icon: (
      <Icon>
        <path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
        <path d="M17 18h1" />
        <path d="M12 18h1" />
        <path d="M7 18h1" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/production/jobs",
    label: "งานผลิต",
    icon: (
      <Icon>
        <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
        <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
        <path d="M12 11h4" />
        <path d="M12 16h4" />
        <path d="M8 11h.01" />
        <path d="M8 16h.01" />
      </Icon>
    ),
    roles: ["ADMIN", "APPROVER"],
  },
  {
    href: "/production/summary",
    label: "สรุปผลผลิต",
    icon: (
      <Icon>
        <path d="M3 3v16a2 2 0 0 0 2 2h16" />
        <path d="M18 17V9" />
        <path d="M13 17V5" />
        <path d="M8 17v-3" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    // ค่าเริ่มต้นปิดทุกบทบาท — typo เห็นเมนูนี้เสมอจากบล็อก canEditBom ใน getVisibleNavItems
    href: "/production/formula",
    label: "แก้ไขสูตร BOM",
    icon: (
      <Icon>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </Icon>
    ),
    roles: [],
  },
  {
    href: "/movements/move",
    label: "จัดตำแหน่งสินค้า",
    icon: (
      <Icon>
        <path d="M8 3 4 7l4 4" />
        <path d="M4 7h16" />
        <path d="m16 21 4-4-4-4" />
        <path d="M20 17H4" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "WAREHOUSE_STAFF"],
  },
  {
    href: "/movements/transfer",
    label: "เบิกสินค้า",
    icon: (
      <Icon>
        <path d="M16 16h6" />
        <path d="M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
        <path d="m3.3 7 8.7 5 8.7-5" />
        <path d="M12 22V12" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "WAREHOUSE_STAFF", "APPROVER"],
  },
  {
    href: "/office-stock-cuts",
    label: "ตัดสต็อกสำนักงานใหญ่",
    icon: <Icon><path d="M3 7h18v14H3zM3 7l3-4h12l3 4M8 14h8" /></Icon>,
    roles: ["ADMIN"],
  },
  {
    href: "/temporary-stock-cuts",
    label: "ตัดสต็อกชั่วคราว",
    icon: (
      <Icon>
        <circle cx="6" cy="6" r="3" />
        <path d="M8.12 8.12 12 12" />
        <path d="M20 4 8.12 15.88" />
        <circle cx="6" cy="18" r="3" />
        <path d="M14.8 14.8 20 20" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/movements/transfer/history",
    label: "ประวัติเบิกสินค้า",
    icon: (
      <Icon>
        <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
        <path d="M14 2v4a2 2 0 0 0 2 2h4" />
        <path d="M10 9H8" />
        <path d="M16 13H8" />
        <path d="M16 17H8" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  // ---- ส่งของออก: บิลจาก Express → หยิบ → แพ็ก → ขึ้นรถ ----
  {
    href: "/outbound",
    label: "ส่งของออก (บิล)",
    icon: (
      <Icon>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6" />
        <path d="m9 15 2 2 4-4" />
      </Icon>
    ),
    roles: ["ADMIN", "MANAGER", "VIEWER"],
  },
  {
    // ค่าเริ่มต้นปิดทุกบทบาท (ไม่โผล่ sidebar จนกว่าจะติ๊ก) — หน้านี้เข้าได้จากปุ่มใน /outbound อยู่แล้ว
    href: "/outbound/upload",
    label: "นำเข้าบิลจากไฟล์ Express",
    icon: (
      <Icon>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6" />
        <path d="M12 18v-6" />
        <path d="m9 15 3-3 3 3" />
      </Icon>
    ),
    roles: [],
  },
  {
    href: "/outbound/office",
    label: "เบิกไปออฟฟิศ",
    icon: <Icon><path d="M3 10h18l-2-7H5l-2 7Z" /><path d="M4 10v11h16V10M9 21v-7h6v7M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" /></Icon>,
    roles: ["ADMIN"],
  },
  {
    href: "/outbound/work-orders",
    label: "กล่อง Q (QR Code)",
    icon: (
      <Icon>
        <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
        <path d="M12 22V12" />
        <path d="m3.3 7 8.7 5 8.7-5" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/outbound/pick",
    label: "หยิบของ",
    icon: (
      <Icon>
        <circle cx="12" cy="12" r="8" />
        <circle cx="12" cy="12" r="3" />
        <path d="m12 2v3" />
        <path d="m12 19v3" />
        <path d="m2 12h3" />
        <path d="m19 12h3" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <circle strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} cx="12" cy="12" r="8" />
          <circle strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} cx="12" cy="12" r="3" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "WAREHOUSE_STAFF", "PACKER"],
  },
  {
    href: "/outbound/pack",
    label: "แพ็กใส่กล่อง",
    icon: (
      <Icon>
        <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
        <path d="M12 22V12" />
        <path d="m3.3 7 8.7 5 8.7-5" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 22V12" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="m3.3 7 8.7 5 8.7-5" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "WAREHOUSE_STAFF", "PACKER"],
  },
  {
    href: "/outbound/loading",
    label: "ของขึ้นรถ",
    icon: (
      <Icon>
        <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
        <path d="M15 18h-5" />
        <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35a1 1 0 0 0-.78-.38H16" />
        <circle cx="7" cy="18" r="2" />
        <circle cx="17" cy="18" r="2" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35a1 1 0 0 0-.78-.38H16" />
          <circle strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} cx="7" cy="18" r="2" />
          <circle strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} cx="17" cy="18" r="2" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "MANAGER", "WAREHOUSE_STAFF", "PACKER"],
  },
  {
    href: "/products",
    label: "สินค้าทั้งหมด",
    icon: (
      <Icon>
        <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
        <path d="m3.3 7 8.7 5 8.7-5" />
        <path d="M12 22V12" />
      </Icon>
    ),
    staffIcon: (
      <div className="w-5 h-5 rounded bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] flex items-center justify-center p-0.5">
        <svg className="w-4 h-4 text-m3-grey-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
        </svg>
      </div>
    ),
    roles: ["ADMIN", "VIEWER", "WAREHOUSE_STAFF"],
  },
  {
    href: "/products/office",
    label: "สินค้าออฟฟิศ",
    icon: <Icon><path d="M3 10h18l-2-7H5l-2 7Z" /><path d="M4 10v11h16V10M9 21v-7h6v7M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" /></Icon>,
    roles: ["ADMIN", "MANAGER", "VIEWER", "WAREHOUSE_STAFF", "STAFF", "PACKER"],
  },
  {
    href: "/approvals",
    label: "อนุมัติการรับเข้า",
    icon: (
      <Icon>
        <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
        <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
        <path d="m9 14 2 2 4-4" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/movements/history",
    label: "ประวัติการเคลื่อนไหว",
    icon: (
      <Icon>
        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M12 7v5l4 2" />
      </Icon>
    ),
    roles: ["ADMIN", "VIEWER"],
  },
  {
    href: "/locations",
    label: "ตำแหน่งสินค้าในโกดัง",
    icon: (
      <Icon>
        <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
        <circle cx="12" cy="10" r="3" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/warehouses/qr",
    label: "QR Code คลังสินค้า",
    icon: (
      <Icon>
        <rect width="5" height="5" x="3" y="3" rx="1" />
        <rect width="5" height="5" x="16" y="3" rx="1" />
        <rect width="5" height="5" x="3" y="16" rx="1" />
        <path d="M21 16h-3a2 2 0 0 0-2 2v3" />
        <path d="M21 21v.01" />
        <path d="M12 7v3a2 2 0 0 1-2 2H7" />
        <path d="M3 12h.01" />
        <path d="M12 3h.01" />
        <path d="M12 16h.01" />
        <path d="M16 12h1" />
        <path d="M21 12v.01" />
        <path d="M12 21v-1" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/shelves/qr",
    label: "บาร์โค้ดชั้นวางสินค้า",
    icon: (
      <Icon>
        <path d="M3 5v14" />
        <path d="M8 5v14" />
        <path d="M12 5v14" />
        <path d="M17 5v14" />
        <path d="M22 5v14" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/shelves/new-barcodes",
    label: "บาร์โค้ดชั้นวางสินค้าใหม่",
    icon: <Icon><path d="M4 4v16M8 4v16M12 4v16M16 4v16M20 4v16" /></Icon>,
    roles: ["ADMIN"],
  },
  {
    href: "/users",
    label: "จัดการพนักงาน",
    icon: (
      <Icon>
        <path d="M18 21a8 8 0 0 0-16 0" />
        <circle cx="10" cy="8" r="5" />
        <path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/login-logs",
    label: "ประวัติการเข้าระบบ",
    icon: (
      <Icon>
        <path d="M16 22h2a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v2.5" />
        <path d="M14 2v4a2 2 0 0 0 2 2h4" />
        <circle cx="8" cy="16" r="6" />
        <path d="M9.585 18.499 8 17l1.414-1.414" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/users/cards",
    label: "บัตรบาร์โค้ดพนักงาน",
    icon: (
      <Icon>
        <path d="M20 7H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2Z" />
        <path d="M16 11h.01" />
        <path d="M12 11H8" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/express-import/receive",
    label: "รับสินค้า เข้า Express",
    icon: (
      <Icon>
        <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/express-import/transfer",
    label: "ย้ายสินค้า เข้า Express",
    icon: (
      <Icon>
        <path d="M8 7h12" />
        <path d="m16 3 4 4-4 4" />
        <path d="M16 17H4" />
        <path d="m8 21-4-4 4-4" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
  {
    href: "/express-import/issue",
    label: "เบิกสินค้า เข้า Express",
    icon: (
      <Icon>
        <path d="M12 22v-9" />
        <path d="M15.51 17.32 12 22l-3.51-4.68" />
        <path d="M6.76 18.32 3 22V8l3.5 2.68" />
        <path d="M21 8v14l-3.76-3.68" />
        <path d="m3.76 10.68 7.16-3.57a2 2 0 0 1 1.79 0l7.23 3.61a1 1 0 0 1 0 1.79l-7.27 3.63a2 2 0 0 1-1.78 0z" />
        <path d="m6.5 6.5 11.5 5.5" />
      </Icon>
    ),
    roles: ["ADMIN"],
  },
];

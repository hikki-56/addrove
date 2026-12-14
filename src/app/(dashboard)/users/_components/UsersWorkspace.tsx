"use client";

import { useEffect, useState } from "react";
import { useEscapeKey } from "@/hooks/use-escape-key";
import type { User, UserRole } from "@/types/models";

const WAREHOUSE_OPTIONS = [
  { id: "wh-1", name: "โกดัง 1" },
  { id: "wh-2", name: "โกดัง 2" },
  { id: "wh-3", name: "โกดัง 3" },
  { id: "wh-4", name: "โกดัง 4" },
  { id: "wh-5", name: "โกดัง 5" },
  { id: "wh-6", name: "สำนักงานใหญ่" },
];

export default function UsersWorkspace() {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterRole, setFilterRole] = useState<string>("");

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);

  // Add Form State
  const [addFullName, setAddFullName] = useState("");
  const [addEmail, setAddEmail] = useState("");
  const [addPassword, setAddPassword] = useState("");
  const [addRole, setAddRole] = useState<UserRole>("WAREHOUSE_STAFF");
  const [addWhAccess, setAddWhAccess] = useState<string[]>(["*"]);
  const [addError, setAddError] = useState("");
  const [addSaving, setAddSaving] = useState(false);

  // Edit Form State
  const [editFullName, setEditFullName] = useState("");
  const [editRole, setEditRole] = useState<UserRole>("WAREHOUSE_STAFF");
  const [editWhAccess, setEditWhAccess] = useState<string[]>([]);
  const [editPassword, setEditPassword] = useState("");
  const [editError, setEditError] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  useEscapeKey(showAddModal, () => setShowAddModal(false));
  useEscapeKey(!!editingUser, () => setEditingUser(null));

  const loadUsers = () => {
    setLoading(true);
    fetch("/api/users")
      .then((r) => r.json())
      .then((d) => {
        if (d.success && Array.isArray(d.data)) {
          setUsers(d.data);
        }
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError("");
    setAddSaving(true);

    try {
      const whAccessStr = addWhAccess.includes("*")
        ? '["*"]'
        : JSON.stringify(addWhAccess);

      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: addFullName,
          email: addEmail,
          password: addPassword,
          role: addRole,
          warehouse_access: whAccessStr,
        }),
      });

      const json = await res.json();
      if (json.success) {
        setShowAddModal(false);
        setAddFullName("");
        setAddEmail("");
        setAddPassword("");
        setAddRole("WAREHOUSE_STAFF");
        setAddWhAccess(["*"]);
        loadUsers();
      } else {
        setAddError(json.message || "เกิดข้อผิดพลาดในการเพิ่มพนักงาน");
      }
    } catch {
      setAddError("เกิดข้อผิดพลาดในการเชื่อมต่อ");
    } finally {
      setAddSaving(false);
    }
  };

  const openEditModal = (user: User) => {
    setEditingUser(user);
    setEditFullName(user.full_name);
    setEditRole(user.role);
    setEditPassword("");
    setEditError("");

    try {
      const list = JSON.parse(user.warehouse_access);
      setEditWhAccess(Array.isArray(list) ? list : ["*"]);
    } catch {
      setEditWhAccess(user.warehouse_access === "*" ? ["*"] : ["wh-1"]);
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setEditError("");
    setEditSaving(true);

    try {
      const whAccessStr = editWhAccess.includes("*")
        ? '["*"]'
        : JSON.stringify(editWhAccess);

      const payload: Record<string, unknown> = {
        full_name: editFullName,
        role: editRole,
        warehouse_access: whAccessStr,
      };
      if (editPassword.trim()) {
        payload.password = editPassword;
      }

      const res = await fetch(`/api/users/${editingUser.user_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (json.success) {
        setEditingUser(null);
        loadUsers();
      } else {
        setEditError(json.message || "เกิดข้อผิดพลาดในการอัปเดตพนักงาน");
      }
    } catch {
      setEditError("เกิดข้อผิดพลาดในการเชื่อมต่อ");
    } finally {
      setEditSaving(false);
    }
  };

  const handleToggleActive = async (user: User) => {
    const action = user.active ? "ปิดใช้งาน" : "เปิดใช้งาน";
    if (!confirm(`คุณแน่ใจหรือไม่ว่าต้องการ ${action} บัญชีของ ${user.full_name}?`))
      return;

    try {
      const res = await fetch(`/api/users/${user.user_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !user.active }),
      });
      const json = await res.json();
      if (json.success) {
        loadUsers();
      } else {
        alert(json.message || "เกิดข้อผิดพลาดในการเปลี่ยนสถานะ");
      }
    } catch {
      alert("เกิดข้อผิดพลาดในการเชื่อมต่อ");
    }
  };

  const toggleWhAccess = (
    whId: string,
    current: string[],
    setFn: (val: string[]) => void
  ) => {
    if (whId === "*") {
      setFn(["*"]);
      return;
    }
    let updated = current.filter((id) => id !== "*");
    if (updated.includes(whId)) {
      updated = updated.filter((id) => id !== whId);
    } else {
      updated.push(whId);
    }
    if (updated.length === 0) updated = ["*"];
    setFn(updated);
  };

  const filteredUsers = users.filter((u) => {
    const q = search.toLowerCase();
    const matchSearch =
      u.full_name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q);
    const matchRole = !filterRole || u.role === filterRole;
    return matchSearch && matchRole;
  });

  const parseWhDisplay = (whAccessStr: string) => {
    try {
      if (whAccessStr === "*" || whAccessStr === '["*"]') return "ทุกโกดัง";
      const list: string[] = JSON.parse(whAccessStr);
      if (list.includes("*")) return "ทุกโกดัง";
      return list
        .map((id) => WAREHOUSE_OPTIONS.find((w) => w.id === id)?.name || id)
        .join(", ");
    } catch {
      return whAccessStr === "*" ? "ทุกโกดัง" : whAccessStr;
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Top Action Row */}
      <div className="flex items-center justify-end pb-1">
        <button
          id="btn-add-staff"
          onClick={() => setShowAddModal(true)}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-m3-primary hover:bg-m3-primary-darker text-white font-bold text-xs sm:text-sm shadow-md shadow-m3-primary/20 cursor-pointer flex-shrink-0 active:scale-95 transition-all"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          เพิ่มพนักงานใหม่
        </button>
      </div>

      {/* Filters Bar */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <svg className="w-4 h-4 text-m3-grey-500 absolute left-3.5 top-1/2 -translate-y-1/2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาชื่อพนักงาน, อีเมล..."
            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm transition-all"
          />
        </div>

        <div className="flex gap-2">
          <select
            value={filterRole}
            onChange={(e) => setFilterRole(e.target.value)}
            className="px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 text-xs sm:text-sm font-semibold focus:outline-none focus:border-m3-grey-800 focus:bg-white cursor-pointer transition-all"
          >
            <option value="">ทุกบทบาท</option>
            <option value="ADMIN">ผู้ดูแลระบบ (Admin)</option>
            <option value="APPROVER">ผู้อนุมัติ (Approver)</option>
            <option value="WAREHOUSE_STAFF">พนักงานคลัง (Staff)</option>
            <option value="PACKER">พนักงานแพ็กของ (Packer)</option>
            <option value="VIEWER">ผู้ชม (Viewer)</option>
          </select>
        </div>
      </div>

      {/* Users Table */}
      <div className="bg-white rounded-xl border border-[rgba(145,158,171,0.2)] shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left border-collapse">
            <thead>
              <tr className="bg-m3-grey-100 text-m3-grey-600 border-b border-[rgba(145,158,171,0.2)]">
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider whitespace-nowrap">ชื่อ-นามสกุล</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider whitespace-nowrap">อีเมล</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider whitespace-nowrap">บทบาท (Role)</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider whitespace-nowrap">สิทธิ์โกดัง</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider whitespace-nowrap">สถานะ</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider whitespace-nowrap text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(145,158,171,0.2)] text-xs sm:text-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="text-center py-12 text-m3-grey-600 font-medium">
                    กำลังโหลดข้อมูลพนักงาน...
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-12 text-m3-grey-600 font-medium">
                    ไม่พบข้อมูลพนักงาน
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => (
                  <tr key={u.user_id} className="hover:bg-m3-grey-100/80 transition-colors">
                    <td className="px-5 py-3.5 font-bold text-m3-grey-800 text-sm whitespace-nowrap">
                      {u.full_name}
                    </td>
                    <td className="px-5 py-3.5 text-m3-grey-600 tabular-nums">
                      {u.email}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      {u.role === "ADMIN" && (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[rgba(0,167,111,0.16)] text-m3-primary-darker border border-[rgba(0,167,111,0.24)]">
                          ผู้ดูแลระบบ
                        </span>
                      )}
                      {u.role === "APPROVER" && (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[rgba(255,171,0,0.16)] text-m3-warning-dark border border-[rgba(255,171,0,0.24)]">
                          ผู้อนุมัติ
                        </span>
                      )}
                      {u.role === "WAREHOUSE_STAFF" && (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[rgba(0,167,111,0.16)] text-m3-primary-darker border border-[rgba(0,167,111,0.24)]">
                          พนักงานคลัง
                        </span>
                      )}
                      {u.role === "PACKER" && (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[rgba(0,184,217,0.08)] text-m3-info-dark border border-[rgba(0,184,217,0.24)]">
                          พนักงานแพ็กของ
                        </span>
                      )}
                      {u.role === "VIEWER" && (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-m3-grey-200 text-m3-grey-700 border border-[rgba(145,158,171,0.2)]">
                          ผู้ชม
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-m3-grey-600 text-xs font-medium">
                      {parseWhDisplay(u.warehouse_access)}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${
                          u.active
                            ? "bg-[rgba(0,167,111,0.16)] text-m3-primary-darker border border-[rgba(0,167,111,0.24)]"
                            : "bg-m3-grey-200 text-m3-grey-600 border border-[rgba(145,158,171,0.2)]"
                        }`}
                      >
                        {u.active ? "ใช้งานอยู่" : "ปิดใช้งาน"}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => openEditModal(u)}
                          className="px-3 py-1.5 rounded-lg bg-m3-grey-200 hover:bg-m3-grey-300 text-m3-grey-700 text-xs font-semibold transition-colors cursor-pointer border border-[rgba(145,158,171,0.2)]"
                        >
                          แก้ไข
                        </button>
                        <button
                          onClick={() => handleToggleActive(u)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer border ${
                            u.active
                              ? "bg-[rgba(255,86,48,0.08)] hover:bg-[rgba(255,86,48,0.16)] text-m3-error-dark border-[rgba(255,86,48,0.24)]"
                              : "bg-[rgba(0,167,111,0.08)] hover:bg-[rgba(0,167,111,0.16)] text-m3-primary-darker border-[rgba(0,167,111,0.24)]"
                          }`}
                        >
                          {u.active ? "ปิดใช้งาน" : "เปิดใช้งาน"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Staff Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-m3-grey-800/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl p-6 max-w-lg w-full border border-[rgba(145,158,171,0.2)] shadow-m3-dropdown scale-in max-h-[90dvh] overflow-y-auto">
            <h3 className="text-base font-bold text-m3-grey-800 mb-4">เพิ่มพนักงานใหม่</h3>

            {addError && (
              <div className="mb-4 p-3 rounded-xl bg-[rgba(255,86,48,0.08)] border border-[rgba(255,86,48,0.24)] text-m3-error-dark text-xs font-medium">
                {addError}
              </div>
            )}

            <form onSubmit={handleAddSubmit} className="space-y-4">
              <div>
                <label htmlFor="add-fullname" className="block text-xs font-semibold text-m3-grey-700 mb-1">ชื่อ-นามสกุล</label>
                <input
                  id="add-fullname"
                  type="text"
                  required
                  value={addFullName}
                  onChange={(e) => setAddFullName(e.target.value)}
                  placeholder="เช่น สมชาย ใจดี"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm"
                />
              </div>

              <div>
                <label htmlFor="add-email" className="block text-xs font-semibold text-m3-grey-700 mb-1">อีเมล (สำหรับเข้าสู่ระบบ)</label>
                <input
                  id="add-email"
                  type="email"
                  required
                  value={addEmail}
                  onChange={(e) => setAddEmail(e.target.value)}
                  placeholder="staff@company.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm"
                />
              </div>

              <div>
                <label htmlFor="add-password" className="block text-xs font-semibold text-m3-grey-700 mb-1">รหัสผ่าน (อย่างน้อย 6 ตัวอักษร)</label>
                <input
                  id="add-password"
                  type="password"
                  required
                  minLength={6}
                  value={addPassword}
                  onChange={(e) => setAddPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm"
                />
              </div>

              <div>
                <label htmlFor="add-role" className="block text-xs font-semibold text-m3-grey-700 mb-1">บทบาท (Role)</label>
                <select
                  id="add-role"
                  value={addRole}
                  onChange={(e) => setAddRole(e.target.value as UserRole)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm cursor-pointer"
                >
                  <option value="WAREHOUSE_STAFF">พนักงานคลัง (รับ/เบิก/ย้ายสินค้าได้)</option>
                  <option value="PACKER">พนักงานแพ็กของ (หยิบ/แพ็ก/ของขึ้นรถ)</option>
                  <option value="APPROVER">ผู้อนุมัติ (อนุมัติรายการเบิกสินค้า)</option>
                  <option value="ADMIN">ผู้ดูแลระบบ (สิทธิ์จัดการเต็มรูปแบบ)</option>
                  <option value="VIEWER">ผู้ชม (ดูข้อมูลได้อย่างเดียว)</option>
                </select>
              </div>

              <div>
                <div className="block text-xs font-semibold text-m3-grey-700 mb-2">สิทธิ์เข้าถึงโกดัง</div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setAddWhAccess(["*"])}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      addWhAccess.includes("*")
                        ? "bg-m3-primary text-white shadow-xs"
                        : "bg-m3-grey-200 text-m3-grey-700 border border-[rgba(145,158,171,0.2)] hover:bg-m3-grey-300"
                    }`}
                  >
                    ทุกโกดัง (*)
                  </button>
                  {WAREHOUSE_OPTIONS.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => toggleWhAccess(w.id, addWhAccess, setAddWhAccess)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        !addWhAccess.includes("*") && addWhAccess.includes(w.id)
                          ? "bg-m3-primary text-white shadow-xs"
                          : "bg-m3-grey-200 text-m3-grey-700 border border-[rgba(145,158,171,0.2)] hover:bg-m3-grey-300"
                      }`}
                    >
                      {w.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-[rgba(145,158,171,0.2)]">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2.5 rounded-xl bg-white border border-[rgba(145,158,171,0.2)] text-m3-grey-700 hover:bg-m3-grey-100 text-xs sm:text-sm font-semibold cursor-pointer active:scale-95"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={addSaving}
                  className="px-5 py-2.5 rounded-xl bg-m3-primary hover:bg-m3-primary-darker text-white font-bold text-xs sm:text-sm shadow-md shadow-m3-primary/20 cursor-pointer disabled:opacity-50 active:scale-95"
                >
                  {addSaving ? "กำลังบันทึก..." : "บันทึกพนักงาน"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Staff Modal */}
      {editingUser && (
        <div className="fixed inset-0 bg-m3-grey-800/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl p-6 max-w-lg w-full border border-[rgba(145,158,171,0.2)] shadow-m3-dropdown scale-in max-h-[90dvh] overflow-y-auto">
            <h3 className="text-base font-bold text-m3-grey-800 mb-4">แก้ไขสิทธิ์พนักงาน</h3>

            {editError && (
              <div className="mb-4 p-3 rounded-xl bg-[rgba(255,86,48,0.08)] border border-[rgba(255,86,48,0.24)] text-m3-error-dark text-xs font-medium">
                {editError}
              </div>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-4">
              <div>
                <label htmlFor="edit-fullname" className="block text-xs font-semibold text-m3-grey-700 mb-1">ชื่อ-นามสกุล</label>
                <input
                  id="edit-fullname"
                  type="text"
                  required
                  value={editFullName}
                  onChange={(e) => setEditFullName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm"
                />
              </div>

              <div>
                <label htmlFor="edit-email" className="block text-xs font-semibold text-m3-grey-600 mb-1">อีเมล (แก้ไขไม่ได้)</label>
                <input
                  id="edit-email"
                  type="email"
                  disabled
                  value={editingUser.email}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-200 border border-[rgba(145,158,171,0.2)] text-m3-grey-600 text-xs sm:text-sm cursor-not-allowed"
                />
              </div>

              <div>
                <label htmlFor="edit-password" className="block text-xs font-semibold text-m3-grey-700 mb-1">เปลี่ยนรหัสผ่านใหม่ (เว้นว่างไว้ถ้าไม่ต้องการเปลี่ยน)</label>
                <input
                  id="edit-password"
                  type="password"
                  minLength={6}
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 placeholder-m3-grey-500 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm"
                />
              </div>

              <div>
                <label htmlFor="edit-role" className="block text-xs font-semibold text-m3-grey-700 mb-1">บทบาท (Role)</label>
                <select
                  id="edit-role"
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as UserRole)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-m3-grey-100 border border-[rgba(145,158,171,0.2)] text-m3-grey-800 focus:outline-none focus:border-m3-grey-800 focus:bg-white focus:ring-2 focus:ring-m3-primary/20 text-xs sm:text-sm cursor-pointer"
                >
                  <option value="WAREHOUSE_STAFF">พนักงานคลัง (รับ/เบิก/ย้ายสินค้าได้)</option>
                  <option value="PACKER">พนักงานแพ็กของ (หยิบ/แพ็ก/ของขึ้นรถ)</option>
                  <option value="APPROVER">ผู้อนุมัติ (อนุมัติรายการเบิกสินค้า)</option>
                  <option value="ADMIN">ผู้ดูแลระบบ (สิทธิ์จัดการเต็มรูปแบบ)</option>
                  <option value="VIEWER">ผู้ชม (ดูข้อมูลได้อย่างเดียว)</option>
                </select>
              </div>

              <div>
                <div className="block text-xs font-semibold text-m3-grey-700 mb-2">สิทธิ์เข้าถึงโกดัง</div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEditWhAccess(["*"])}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      editWhAccess.includes("*")
                        ? "bg-m3-primary text-white shadow-xs"
                        : "bg-m3-grey-200 text-m3-grey-700 border border-[rgba(145,158,171,0.2)] hover:bg-m3-grey-300"
                    }`}
                  >
                    ทุกโกดัง (*)
                  </button>
                  {WAREHOUSE_OPTIONS.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => toggleWhAccess(w.id, editWhAccess, setEditWhAccess)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        !editWhAccess.includes("*") && editWhAccess.includes(w.id)
                          ? "bg-m3-primary text-white shadow-xs"
                          : "bg-m3-grey-200 text-m3-grey-700 border border-[rgba(145,158,171,0.2)] hover:bg-m3-grey-300"
                      }`}
                    >
                      {w.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-[rgba(145,158,171,0.2)]">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2.5 rounded-xl bg-white border border-[rgba(145,158,171,0.2)] text-m3-grey-700 hover:bg-m3-grey-100 text-xs sm:text-sm font-semibold cursor-pointer active:scale-95"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-5 py-2.5 rounded-xl bg-m3-primary hover:bg-m3-primary-darker text-white font-bold text-xs sm:text-sm shadow-md shadow-m3-primary/20 cursor-pointer disabled:opacity-50 active:scale-95"
                >
                  {editSaving ? "กำลังอัปเดต..." : "บันทึกการแก้ไข"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

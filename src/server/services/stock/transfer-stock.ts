import { parseTransferMetadata } from "@/lib/transfer-notification-utils";
import type { Document, StockMovement, Product } from "@/types/models";
import { withStockLocks, formatStockLockKey } from "@/server/locking";
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  failIdempotencyKey,
  computePayloadHash,
} from "@/server/idempotency";
import {
  CreateTransferSchema,
  SubmitTransferSchema,
  ApproveTransferSchema,
  CompleteTransferSchema,
  CancelTransferSchema,
  type EditTransferInput,
  type CreateTransferInput,
  type SubmitTransferInput,
  type ApproveTransferInput,
  type CompleteTransferInput,
  type CancelTransferInput,
} from "@/types/api";
import {
  StockUseCaseDeps,
  findWarehouse,
} from "./shared";
import {
  StockNotFoundError,
  InvalidTransferStateError,
  InsufficientStockError,
  UnauthorizedStockOperationError,
} from "./stock-errors";
import { hasWarehouseAccess } from "@/server/api-response";
import { executeAtomicOperation } from "./atomic-stock-executor";
import { appendRows, SHEETS, getWarehouseSheetName } from "@/server/google-sheets/client";
import { normalizeWarehouseId, getWarehouseName } from "@/lib/warehouse-utils";
import { cleanExpressCode, todayBangkokIsoDate } from "@/lib/express-status-utils";
export {
  CreateTransferSchema,
  SubmitTransferSchema,
  ApproveTransferSchema,
  CompleteTransferSchema,
  CancelTransferSchema,
  type CreateTransferInput,
  type SubmitTransferInput,
  type ApproveTransferInput,
  type CompleteTransferInput,
  type CancelTransferInput,
};

async function resolveTransferItem(repo: StockUseCaseDeps["repo"], input: Omit<EditTransferInput, "edit_revision">) {
  const fromWh = await findWarehouse(repo, input.from_warehouse_id);
  const toWh = await findWarehouse(repo, input.to_warehouse_id);
  if (!fromWh || !toWh) {
    throw new StockNotFoundError("ไม่พบโกดังต้นทางหรือโกดังปลายทาง");
  }

  if (fromWh.warehouse_id === toWh.warehouse_id) {
    throw new InvalidTransferStateError("โกดังต้นทางและโกดังปลายทางต้องไม่ซ้ำกัน");
  }

  // Lookup product by product_id, SKU or Barcode to snapshot product details
  const cleanProdId = (input.product_id || "").trim();
  let prod = await repo.products.findById(cleanProdId);
  if (!prod) {
    prod = await repo.products.findBySku(cleanProdId);
  }
  if (!prod) {
    // Fallback: check if product_id without 'prod-' prefix matches SKU
    const cleanSku = cleanProdId.replace(/^prod-/, "");
    prod = await repo.products.findBySku(cleanSku);
  }
  if (!prod) {
    // Fallback: lookup by barcode (e.g. 13-digit barcode)
    prod = await repo.products.findByBarcode(cleanProdId);
  }
  if (!prod && input.barcode) {
    prod = await repo.products.findByBarcode(input.barcode.trim());
  }
  if (!prod && input.sku) {
    const inputSku = input.sku.trim();
    prod =
      (await repo.products.findBySku(inputSku)) ||
      (await repo.products.findById(inputSku));
  }
  if (!prod) {
    // The PRODUCTS master sheet is not the source of truth for stock: a SKU can
    // hold real stock in a warehouse sheet without ever being registered there.
    // Issue and move already transfer such items, so failing here made transfer
    // the odd one out. Fall back to the snapshot the client sends alongside the
    // id (it comes from the same warehouse row the balance is read from), and
    // only give up when there is nothing to identify the product with at all.
    const fallbackSku = (input.sku || "").trim();
    const fallbackBarcode = (input.barcode || "").trim();
    // Only the caller-supplied sku/barcode count as identification. Deriving one
    // from product_id would let any unknown id through, and the balance check
    // below is what ultimately proves the SKU is real stock in the source warehouse.
    if (!fallbackSku && !fallbackBarcode) {
      throw new StockNotFoundError(`ไม่พบข้อมูลสินค้าสำหรับรหัส "${input.product_id}"`);
    }
    prod = {
      product_id: cleanProdId || `prod-${fallbackSku}`,
      sku: fallbackSku || fallbackBarcode,
      barcode: fallbackBarcode || fallbackSku,
      product_name: (input.product_name || "").trim() || `สินค้า ${fallbackSku || fallbackBarcode}`,
      category: "ทั่วไป",
      base_unit: "ชิ้น",
      minimum_stock: 0,
      description: "",
      active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
  }

  const rawFromLoc = input.from_location_id || prod.location || "";
  const rawToLoc = input.to_location_id || "";

  const finalFromLocId = rawFromLoc.trim();
  const finalToLocId = rawToLoc.trim();

  // Check TOTAL warehouse stock across all locations in source warehouse
  const currentWarehouseBalance = typeof repo.movements.getWarehouseBalance === "function"
    ? await repo.movements.getWarehouseBalance(prod.product_id, fromWh.warehouse_id)
    : await repo.movements.getBalance(prod.product_id, fromWh.warehouse_id, rawFromLoc);

  const prodSnapshotQty = Number(prod.quantity ?? prod.total_quantity ?? 0);
  // Ledger (movements + summary) is the source of truth; the PRODUCTS snapshot only fills in
  // when this warehouse has no balance signal at all (initial import, no ledger rows yet)
  let effectiveBalance = currentWarehouseBalance;
  if (effectiveBalance <= 0 && prodSnapshotQty > effectiveBalance) {
    effectiveBalance = prodSnapshotQty;
  }

  if (effectiveBalance < input.qty) {
    throw new InsufficientStockError(
      `ยอดคงเหลือรวมสินค้าในโกดังต้นทาง (${effectiveBalance}) ไม่เพียงพอสำหรับจำนวนที่ต้องการย้าย (${input.qty})`
    );
  }

  const finalBarcode =
    (input.barcode && input.barcode.trim() !== "-" && input.barcode.trim() !== "" ? input.barcode.trim() : "") ||
    (prod.barcode && prod.barcode.trim() !== "-" && prod.barcode.trim() !== "" ? prod.barcode.trim() : "") ||
    prod.sku ||
    cleanProdId;

  const finalSku = (input.sku && input.sku.trim() ? input.sku.trim() : "") || prod.sku || cleanProdId.replace(/^prod-/, "");
  const finalProdName = (input.product_name && input.product_name.trim() ? input.product_name.trim() : "") || prod.product_name || `สินค้า ${finalSku}`;
  return {
    from_warehouse_id: fromWh.warehouse_id,
    to_warehouse_id: toWh.warehouse_id,
    from_location_id: finalFromLocId,
    to_location_id: finalToLocId,
    product_id: prod.product_id,
    sku: finalSku,
    barcode: finalBarcode,
    product_name: finalProdName,
    base_unit: prod.base_unit || "ชิ้น",
    qty: input.qty,
  };
}

export async function createTransfer(
  deps: StockUseCaseDeps,
  input: CreateTransferInput & { user_id: string; role?: string; correlation_id?: string; warehouse_access?: string | string[] }
): Promise<Document> {
  const fromWhKey = formatStockLockKey(input.from_warehouse_id, "*", input.product_id);
  const toWhKey = formatStockLockKey(input.to_warehouse_id, "*", input.product_id);

  if (input.from_warehouse_id === input.to_warehouse_id) {
    throw new InvalidTransferStateError("โกดังต้นทางและโกดังปลายทางต้องไม่ซ้ำกัน");
  }

  // Check warehouse authorization for source warehouse if restricted
  if (input.role && input.role !== "ADMIN" && input.warehouse_access !== undefined) {
    const hasFrom = hasWarehouseAccess(input.warehouse_access, input.from_warehouse_id);
    if (!hasFrom) {
      throw new UnauthorizedStockOperationError("คุณไม่มีสิทธิ์เข้าถึงโกดังต้นทาง");
    }
  }

  return executeAtomicOperation({
    repo: deps.repo,
    operationType: "TRANSFER_CREATE",
    idempotencyKey: input.idempotency_key,
    actorId: input.user_id,
    actorRole: input.role || "STAFF",
    correlationId: input.correlation_id,
    lockKeys: [fromWhKey, toWhKey],
    auditAction: "STOCK_TRANSFER_CREATE",
    warehouseId: input.from_warehouse_id,
    payload: input,
    execute: async ({ repo }) => {
      const item = await resolveTransferItem(repo, input);
      const notePayload = JSON.stringify({
        ...item,
        moved_by: input.moved_by || "",
        assigned_to_user_id: input.assigned_to_user_id || "",
        assigned_to_name: input.assigned_to_name || input.moved_by || "",
        assigned_by_user_id: input.user_id,
        created_by: (input as any).created_by || input.user_id,
        created_by_name: (input as any).created_by_name || (input.role === "ADMIN" ? "ผู้ดูแลระบบ (Admin)" : "Admin"),
        original_note: input.note,
        idempotency_key: input.idempotency_key,
      });

      // Always create document in PENDING status. Stock movements are created when completed by assigned staff.
      const doc = await repo.documents.create({
        document_type: "TRANSFER",
        reference_no: input.reference_no,
        document_date: input.document_date,
        status: "PENDING",
        note: notePayload,
        created_by: (input as any).created_by || input.user_id,
        assigned_to_user_id: input.assigned_to_user_id || "",
        assigned_to_name: input.assigned_to_name || input.moved_by || "",
        assigned_by_user_id: input.user_id,
      });

      return doc;
    },
  });
}

export async function editPendingTransfer(
  { repo }: StockUseCaseDeps,
  id: string,
  input: EditTransferInput,
  actor: { id: string; role: string }
): Promise<Document> {
  if (actor.role !== "ADMIN") throw new UnauthorizedStockOperationError("เฉพาะแอดมินเท่านั้นที่แก้ไขใบเบิกได้");
  if (!repo.documents.mutate) throw new Error("Document mutations unavailable");
  const updated = await repo.documents.mutate(id, async (doc) => {
    const meta = parseTransferMetadata(doc.note);
    if (doc.document_type !== "TRANSFER" || doc.status !== "PENDING" ||
        meta.kind === "LEGACY_IMPORT_REFERENCE" || meta.status === "WAITING_APPROVAL") {
      throw new InvalidTransferStateError("แก้ไขได้เฉพาะใบเบิกที่ยังไม่ได้ส่งรออนุมัติ");
    }
    if ((meta.edit_revision ?? 0) !== input.edit_revision) {
      throw new InvalidTransferStateError("ใบเบิกนี้มีการแก้ไขแล้ว กรุณาเปิดรายการล่าสุดอีกครั้ง");
    }
    const item = await resolveTransferItem(repo, input);
    return { note: JSON.stringify({
      ...meta,
      ...item,
      current_step: 0,
      current_step_text: undefined,
      last_active_at: undefined,
      last_active_user_id: undefined,
      source_allocations: [],
      edit_revision: input.edit_revision + 1,
      edited_by: actor.id,
      edited_at: new Date().toISOString(),
    }) };
  });
  if (!updated) throw new StockNotFoundError("ไม่พบใบเบิกสินค้า");
  return updated;
}

interface SubmitTransferMoveInput {
  editRevision?: number;
  fromLocationId?: string;
  toLocationId?: string;
  sourceAllocations?: Array<{ location_id: string; qty: number }>;
  userId?: string;
  userName?: string;
  userRole?: string;
}

function buildTransferSubmissionUpdates(
  doc: Readonly<Document>,
  input: SubmitTransferMoveInput
): Partial<Document> | null {
  if (doc.document_type !== "TRANSFER") {
    throw new InvalidTransferStateError("เอกสารนี้ไม่ใช่ใบย้ายสินค้า");
  }
  if (doc.status === "COMPLETED" || doc.status === "WAITING_APPROVAL") return null;
  if (doc.status === "CANCELLED" || doc.status === "REJECTED") {
    throw new InvalidTransferStateError("ไม่สามารถส่งย้ายสินค้าที่ยกเลิกหรือถูกปฏิเสธแล้วได้");
  }

  let meta: Record<string, any> = {};
  try {
    meta = JSON.parse(doc.note || "{}") as Record<string, any>;
  } catch {}

  if ((meta.edit_revision ?? 0) !== (input.editRevision ?? 0)) {
    throw new InvalidTransferStateError("ใบเบิกมีการแก้ไข กรุณาปิดแล้วเปิดใบล่าสุดเพื่อสแกนอีกครั้ง");
  }

  const rawAllocations = Array.isArray(input.sourceAllocations) && input.sourceAllocations.length > 0
    ? input.sourceAllocations
    : meta.source_allocations || [];
  const finalFromLoc = String(
    input.fromLocationId ||
      meta.from_location_id ||
      (rawAllocations.length > 0 ? rawAllocations[0].location_id : "A1")
  ).trim();
  const finalToLoc = String(input.toLocationId || meta.to_location_id || "A1").trim();
  const moverName = input.userName?.trim() || input.userId || "พนักงาน";

  meta.from_location_id = finalFromLoc;
  meta.to_location_id = finalToLoc;
  meta.source_allocations = rawAllocations;
  meta.current_step = 4;
  meta.current_step_text = "ย้ายสินค้าแล้ว (รอ Admin อนุมัติ)";
  meta.moved_at = new Date().toISOString();
  meta.moved_by = moverName;
  meta.assigned_to_name = moverName;
  meta.mover_user_id = input.userId || "";

  const currentAssignee = String(doc.assigned_to_user_id || meta.assigned_to_user_id || "").trim();
  const isAssigneeOrUnassigned = !currentAssignee || currentAssignee === (input.userId || "").trim();
  if (isAssigneeOrUnassigned || input.userRole === "ADMIN") {
    meta.assigned_to_user_id = isAssigneeOrUnassigned ? (input.userId || "") : currentAssignee;
  }

  const finalAssignedUserId = String(meta.assigned_to_user_id || currentAssignee || "").trim();
  const finalAssignedName =
    isAssigneeOrUnassigned || input.userRole === "ADMIN"
      ? moverName
      : String(doc.assigned_to_name || meta.assigned_to_name || moverName);

  return {
    status: "WAITING_APPROVAL",
    note: JSON.stringify(meta),
    assigned_to_name: finalAssignedName,
    assigned_to_user_id: finalAssignedUserId,
  };
}

export async function submitTransferMove(
  deps: StockUseCaseDeps,
  docId: string,
  input: SubmitTransferMoveInput
): Promise<Document> {
  const verifySubmission = async (documentId: string): Promise<Document> => {
    // A successful writer response is not proof that the row changed. The old
    // Apps Script importer acknowledged update requests without writing them.
    const persisted = await deps.repo.documents.findById(documentId, { forceFresh: true });
    if (!persisted || !["WAITING_APPROVAL", "COMPLETED"].includes(persisted.status)) {
      throw new InvalidTransferStateError("ยังบันทึกการส่งงานไม่สำเร็จ กรุณาลองส่งใบเดิมอีกครั้ง ไม่ต้องย้ายสินค้าซ้ำ");
    }
    return persisted;
  };
  if (deps.repo.documents.mutate) {
    const updated = await deps.repo.documents.mutate(docId, (doc) =>
      buildTransferSubmissionUpdates(doc, input)
    );
    if (!updated) throw new StockNotFoundError("ไม่พบเอกสารใบย้ายสินค้า");
    return verifySubmission(updated.document_id);
  }

  const doc =
    (await deps.repo.documents.findById(docId, { forceFresh: true })) ||
    (await deps.repo.documents.findByNo(docId, { forceFresh: true }));
  if (!doc) throw new StockNotFoundError("ไม่พบเอกสารใบย้ายสินค้า");

  const updates = buildTransferSubmissionUpdates(doc, input);
  if (!updates) return doc;

  if (deps.repo.documents.updateDoc) {
    await deps.repo.documents.updateDoc(doc.document_id, updates);
  } else {
    await deps.repo.documents.updateNote(doc.document_id, updates.note || doc.note);
    await deps.repo.documents.updateStatus(doc.document_id, "WAITING_APPROVAL");
  }

  return verifySubmission(doc.document_id);
}

export async function completeTransfer(
  deps: StockUseCaseDeps,
  docId: string,
  toLocationId?: string,
  fromLocationId?: string,
  userId?: string,
  userRole?: string,
  warehouseAccess?: string | string[],
  sourceAllocations?: Array<{ location_id: string; qty: number }>,
  userName?: string
): Promise<Document> {
  if (userRole === "VIEWER") {
    throw new UnauthorizedStockOperationError("คุณไม่มีสิทธิ์ในการปิดงานใบย้ายสินค้า");
  }

  let doc =
    (await deps.repo.documents.findById(docId)) ||
    (await deps.repo.documents.findByNo(docId));
  if (!doc && typeof deps.repo.documents.findAll === "function") {
    const allDocs = await deps.repo.documents.findAll({ page: 1, limit: 9999, document_type: "TRANSFER" as any });
    const cleanTargetId = docId.trim().toLowerCase();
    doc = allDocs.data.find(
      (d) =>
        d.document_id.trim().toLowerCase() === cleanTargetId ||
        d.document_no.trim().toLowerCase() === cleanTargetId
    ) || null;
  }
  if (!doc) throw new StockNotFoundError("ไม่พบเอกสารใบย้ายสินค้า");
  if (doc.document_type !== "TRANSFER") {
    throw new InvalidTransferStateError("เอกสารนี้ไม่ใช่ใบย้ายสินค้า");
  }

  // Idempotent completion check
  if (doc.status === "COMPLETED") {
    return doc;
  }

  if (doc.status === "CANCELLED" || doc.status === "REJECTED") {
    throw new InvalidTransferStateError("ไม่สามารถเปลี่ยนใบย้ายที่ยกเลิกแล้วเป็น COMPLETED");
  }

  interface TransferMetadata {
    from_warehouse_id: string;
    to_warehouse_id: string;
    from_location_id?: string;
    to_location_id?: string;
    source_allocations?: Array<{ location_id: string; qty: number }>;
    product_id: string;
    sku?: string;
    barcode?: string;
    product_name?: string;
    category?: string;
    base_unit?: string;
    supplier?: string;
    qty: number;
    moved_by?: string;
    assigned_to_user_id?: string;
    assigned_to_name?: string;
    idempotency_key?: string;
    completed_at?: string;
    completed_by?: string;
    completed_by_name?: string;
    express_tag?: string;
    express_status?: string;
    original_note?: string;
    [key: string]: any;
  }

  let parsedRaw: Record<string, any> = {};
  try {
    if (doc.note && typeof doc.note === "string") {
      const trimmedNote = doc.note.trim();
      if (trimmedNote.startsWith("{")) {
        parsedRaw = JSON.parse(trimmedNote);
      } else {
        parsedRaw.original_note = trimmedNote;
      }
    }
  } catch {
    parsedRaw = {};
  }

  // Safe fallback and normalization
  const rawFromWh = parsedRaw.from_warehouse_id || (doc as any).from_warehouse_id || (doc as any).warehouse_id || "wh-1";
  const rawToWh = parsedRaw.to_warehouse_id || (doc as any).to_warehouse_id || "wh-2";
  const rawProdId = parsedRaw.product_id || (doc as any).product_id || (doc as any).sku || parsedRaw.sku || "";
  const rawQty = Number(parsedRaw.qty !== undefined && parsedRaw.qty !== null ? parsedRaw.qty : ((doc as any).qty || (doc as any).items?.[0]?.qty || 1));

  const meta: TransferMetadata = {
    ...parsedRaw,
    from_warehouse_id: normalizeWarehouseId(rawFromWh),
    to_warehouse_id: normalizeWarehouseId(rawToWh),
    product_id: rawProdId,
    qty: isNaN(rawQty) || rawQty <= 0 ? 1 : rawQty,
  };

  if (!meta.from_warehouse_id || !meta.to_warehouse_id || !meta.product_id) {
    throw new InvalidTransferStateError("ข้อมูลเอกสารใบย้ายสินค้าไม่สมบูรณ์หรือไม่ถูกต้อง");
  }

  let realUserId = userId;
  let realUserRole = userRole;
  let realWarehouseAccess = warehouseAccess;
  let rawFromLoc = fromLocationId || "";

  // Handle signature overload when called as completeTransfer(deps, docId, toLocId, userId, userRole, warehouseAccess)
  if (
    fromLocationId &&
    (fromLocationId.startsWith("user-") ||
      fromLocationId.startsWith("usr-") ||
      fromLocationId.startsWith("admin-") ||
      fromLocationId.startsWith("staff-")) &&
    (userId === "WAREHOUSE_STAFF" || userId === "ADMIN" || userId === "VIEWER" || !userId)
  ) {
    realUserId = fromLocationId;
    realUserRole = userId;
    realWarehouseAccess = userRole;
    rawFromLoc = meta.from_location_id || "A1";
  } else if (!rawFromLoc) {
    rawFromLoc = meta.from_location_id || "A1";
  }

  // Warehouse authorization check: receiver MUST have destination warehouse access (unless ADMIN or APPROVER)
  if (realUserRole && realUserRole !== "ADMIN" && realUserRole !== "APPROVER" && realWarehouseAccess !== undefined) {
    const hasTo = hasWarehouseAccess(realWarehouseAccess, meta.to_warehouse_id);
    if (!hasTo) {
      throw new UnauthorizedStockOperationError("คุณไม่มีสิทธิ์ในโกดังปลายทางสำหรับเอกสารใบย้ายสินค้านี้");
    }
  }

  // Approval policy: a PENDING task the worker never submitted must not be closed by an approver role.
  // ADMIN may close it directly (reconciliation); the assigned staff path below stays as designed.
  if (doc.status === "PENDING" && (realUserRole === "MANAGER" || realUserRole === "APPROVER")) {
    throw new InvalidTransferStateError(
      "ใบย้ายนี้ยังไม่ถูกพนักงานส่งงาน กรุณารอพนักงานที่ได้รับมอบหมายกดส่งงานก่อนอนุมัติ หรือใช้บัญชี Admin"
    );
  }

  const normId = (id?: string) =>
    (id || "")
      .trim()
      .toLowerCase()
      .replace(/^usr-/, "")
      .replace(/^user-/, "");

  // Assignee authorization check: non-ADMIN/MANAGER/APPROVER user MUST be the assigned staff member
  if (realUserRole && realUserRole !== "ADMIN" && realUserRole !== "MANAGER" && realUserRole !== "APPROVER") {
    const assignedUserId = String(doc.assigned_to_user_id || meta.assigned_to_user_id || "").trim();
    const assignedName = String(doc.assigned_to_name || meta.assigned_to_name || meta.moved_by || "").trim();
    const actorId = String(realUserId || "").trim();
    const normActorId = normId(actorId);

    const cleanAssignedName = assignedName.toLowerCase().replace(/^(?:พนักงาน|มอบหมาย|ย้ายโดย):\s*/i, "").trim();
    const isGenericStaff =
      !cleanAssignedName ||
      cleanAssignedName === "พนักงาน" ||
      cleanAssignedName === "พนักงานโกดัง" ||
      cleanAssignedName === "ผู้ใช้งานระบบ";

    if (assignedUserId) {
      // Primary check by User ID
      const normAssignedId = normId(assignedUserId);
      if (normAssignedId === normActorId) {
        // Direct User ID match -> Authorized
      } else {
        // Fallback for tasks created with dummy IDs (e.g. usr-staff-01) where assigned_to_name matches user
        let isNameAuthorized = false;
        if (!isGenericStaff) {
          if (deps.repo.users && typeof deps.repo.users.findAll === "function") {
            try {
              const allUsers = await deps.repo.users.findAll();
              const matchingUsers = (allUsers || []).filter((u: any) => {
                if (u && u.active === false) return false;
                const uName = String(u.full_name || u.name || "").trim().toLowerCase();
                return uName === cleanAssignedName;
              });

              if (matchingUsers.length === 1) {
                const matchedUserId = matchingUsers[0].user_id || (matchingUsers[0] as any).id;
                if (normId(matchedUserId) === normActorId) {
                  isNameAuthorized = true;
                }
              }
            } catch {}
          }
        }

        if (!isNameAuthorized) {
          throw new UnauthorizedStockOperationError("คุณไม่ใช่ผู้ได้รับมอบหมายให้ปิดงานใบย้ายสินค้านี้");
        }
      }
    } else if (assignedName) {
      // Legacy Fallback when assigned_to_user_id is missing
      if (!isGenericStaff) {
        let matchingUsers: any[] = [];
        if (deps.repo.users && typeof deps.repo.users.findAll === "function") {
          try {
            const allUsers = await deps.repo.users.findAll();
            matchingUsers = (allUsers || []).filter((u: any) => {
              if (u && u.active === false) return false;
              const uName = String(u.full_name || u.name || "").trim().toLowerCase();
              return uName === cleanAssignedName;
            });
          } catch {}
        }

        if (matchingUsers.length === 1) {
          const matchedUserId = matchingUsers[0].id || matchingUsers[0].user_id;
          if (normId(matchedUserId) !== normActorId) {
            throw new UnauthorizedStockOperationError("คุณไม่ใช่ผู้ได้รับมอบหมายให้ปิดงานใบย้ายสินค้านี้");
          }
        } else {
          throw new UnauthorizedStockOperationError(
            "ใบงานนี้ไม่มีรหัสผู้รับมอบหมาย (User ID) และพบพนักงานชื่อนี้หลายคน/ไม่พบในระบบ กรุณาให้ Admin มอบหมายงานใหม่"
          );
        }
      }
    }
  }

  const effectiveAllocations = (Array.isArray(sourceAllocations) && sourceAllocations.length > 0)
    ? sourceAllocations
    : (Array.isArray(meta.source_allocations) && meta.source_allocations.length > 0)
    ? meta.source_allocations
    : [];

  const finalFromLocId = (rawFromLoc || meta.from_location_id || (effectiveAllocations.length > 0 ? effectiveAllocations[0].location_id : "A1")).trim();
  if (!finalFromLocId) {
    throw new InvalidTransferStateError("กรุณาระบุ/สแกนตำแหน่งต้นทางในการย้ายสินค้า");
  }

  const rawToLoc = toLocationId || meta.to_location_id || "";
  const finalToLocId = (rawToLoc || "A1").trim();
  if (!finalToLocId) {
    throw new InvalidTransferStateError("กรุณาระบุ/สแกนตำแหน่งปลายทางในการย้ายสินค้า");
  }

  const executorId = realUserId || doc.created_by || "staff";

  // Validate source and destination location existence and active status if location repository is available
  if (deps.repo.locations) {
    const allLocations = await deps.repo.locations.findAll();
    if (Array.isArray(allLocations) && allLocations.length > 0) {
      const matchedSourceLoc = allLocations.find(
        (l) =>
          (l.location_id === rawFromLoc ||
            l.location_code === rawFromLoc ||
            l.location_id === finalFromLocId ||
            l.location_code === finalFromLocId) &&
          (l.warehouse_id === meta.from_warehouse_id || l.warehouse_id === meta.from_warehouse_id.replace(/^wh-0*/, "wh-"))
      );

      if (matchedSourceLoc && matchedSourceLoc.active === false) {
        throw new InvalidTransferStateError(`ตำแหน่งต้นทาง "${rawFromLoc}" ไม่พร้อมใช้งาน (Inactive)`);
      }

      const matchedDestLoc = allLocations.find(
        (l) =>
          (l.location_id === rawToLoc ||
            l.location_code === rawToLoc ||
            l.location_id === finalToLocId ||
            l.location_code === finalToLocId) &&
          (l.warehouse_id === meta.to_warehouse_id || l.warehouse_id === meta.to_warehouse_id.replace(/^wh-0*/, "wh-"))
      );

      if (matchedDestLoc && matchedDestLoc.active === false) {
        throw new InvalidTransferStateError(`ตำแหน่งปลายทาง "${rawToLoc}" ไม่พร้อมใช้งาน (Inactive)`);
      }
    }
  }

  let product = await deps.repo.products.findById(meta.product_id);
  if (!product) {
    const rawSku = meta.product_id.replace(/^prod-/, "");
    product = await deps.repo.products.findBySku(rawSku);
  }
  if (!product && meta.sku) {
    product = await deps.repo.products.findBySku(meta.sku);
  }
  if (!product && meta.barcode) {
    product = await deps.repo.products.findByBarcode(meta.barcode);
  }

  const skuVal = (product && product.sku) || meta.sku || meta.product_id.replace(/^prod-/, "");
  const prodObj: Product = product || {
    product_id: meta.product_id,
    sku: skuVal,
    barcode: meta.barcode || skuVal,
    product_name: meta.product_name || skuVal,
    category: meta.category || "ทั่วไป",
    base_unit: meta.base_unit || "ชิ้น",
    minimum_stock: 0,
    supplier: meta.supplier || "",
    description: "",
    active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const fromLock = formatStockLockKey(meta.from_warehouse_id, finalFromLocId, meta.product_id);
  const toLock = formatStockLockKey(meta.to_warehouse_id, finalToLocId, meta.product_id);

  const opPayload = {
    docId: doc.document_id,
    toLocationId: finalToLocId,
    fromLocationId: finalFromLocId,
    sourceAllocations: Array.isArray(sourceAllocations) && sourceAllocations.length > 0 ? sourceAllocations : undefined,
  };
  const attemptHash = computePayloadHash(opPayload);

  return executeAtomicOperation({
    repo: deps.repo,
    operationType: "TRANSFER_COMPLETE",
    idempotencyKey: `complete-transfer-${doc.document_id}-${attemptHash}`,
    actorId: executorId,
    actorRole: userRole || "STAFF",
    lockKeys: [fromLock, toLock],
    auditAction: "STOCK_TRANSFER_COMPLETE",
    warehouseId: meta.to_warehouse_id,
    payload: opPayload,
    execute: async ({ repo }) => {
      // Re-check document status after acquiring lock
      const freshDoc =
        (await repo.documents.findById(doc.document_id)) ||
        (await repo.documents.findByNo(doc.document_id));
      if (freshDoc && freshDoc.status === "COMPLETED") {
        return freshDoc;
      }
      if (freshDoc && freshDoc.status === "CANCELLED") {
        throw new InvalidTransferStateError("ไม่สามารถเปลี่ยนใบย้ายที่ยกเลิกแล้วเป็น COMPLETED");
      }

      // ต้องเช็ค movement เดิมก่อนการตรวจยอดสต๊อก: รอบก่อนอาจสร้าง movement สำเร็จแล้ว
      // แต่ตายก่อนอัปเดตสถานะเอกสาร ยอดต้นทางที่ถูกหักไปแล้วจะทำให้การกดอนุมัติซ้ำ
      // ชน InsufficientStock ทั้งที่งานนั้นบันทึกสต๊อกครบแล้ว
      const existingMovements = await repo.movements.findByDocumentId(doc.document_id);
      const hasIn = existingMovements.some((m: StockMovement) => m.movement_type === "TRANSFER_IN");

      // Check if multi-source location picking allocations are provided
      let allocations = (Array.isArray(sourceAllocations) && sourceAllocations.length > 0)
        ? sourceAllocations.filter((a) => a && a.location_id && Number(a.qty) > 0)
        : (Array.isArray(meta.source_allocations) && meta.source_allocations.length > 0)
        ? meta.source_allocations.filter((a) => a && a.location_id && Number(a.qty) > 0)
        : [];

      if (!hasIn && allocations.length === 0 && repo.stockSummary.allocateTransferSources) {
        allocations = await repo.stockSummary.allocateTransferSources(
          prodObj.product_id, meta.from_warehouse_id, meta.qty, finalFromLocId
        );
      }

      if (!hasIn && allocations.length > 0) {
        const totalAllocatedQty = allocations.reduce((sum, a) => sum + Number(a.qty), 0);
        if (totalAllocatedQty !== meta.qty) {
          throw new InvalidTransferStateError(
            `จำนวนสินค้ารวมที่เลือกจากทุกตำแหน่ง (${totalAllocatedQty.toLocaleString()} ชิ้น) ไม่ตรงกับจำนวนตามใบงาน (${meta.qty.toLocaleString()} ชิ้น)`
          );
        }

        // Validate stock balance for each source location inside atomic lock
        for (const alloc of allocations) {
          const locId = alloc.location_id.trim();
          const allocQty = Number(alloc.qty);
          let bal = await repo.movements.getBalance(
            meta.product_id,
            meta.from_warehouse_id,
            locId
          );
          if (bal < allocQty && typeof repo.movements.getWarehouseBalance === "function") {
            const whBal = await repo.movements.getWarehouseBalance(meta.product_id, meta.from_warehouse_id);
            if (whBal >= allocQty) {
              bal = whBal;
            }
          }
          if (bal < allocQty) {
            throw new InsufficientStockError(
              `ยอดสินค้าในตำแหน่ง "${locId}" มีเพียง ${bal.toLocaleString()} ชิ้น ไม่เพียงพอสำหรับจำนวนที่เลือกหยิบ ${allocQty.toLocaleString()} ชิ้น`
            );
          }
        }
      } else if (!hasIn) {
        // Single location fallback
        let currentSourceBalance = await repo.movements.getBalance(
          meta.product_id,
          meta.from_warehouse_id,
          finalFromLocId
        );
        if (currentSourceBalance < meta.qty && typeof repo.movements.getWarehouseBalance === "function") {
          const whBal = await repo.movements.getWarehouseBalance(meta.product_id, meta.from_warehouse_id);
          if (whBal >= meta.qty) {
            currentSourceBalance = whBal;
          }
        }

        const prodSnapshotQty = Number(prodObj.quantity ?? (prodObj as any).total_quantity ?? 0);
        const effectiveSourceBal = Math.max(currentSourceBalance, prodSnapshotQty);

        if (effectiveSourceBal < meta.qty) {
          throw new InsufficientStockError(
            `ยอดสินค้าในโกดังต้นทางมีเพียง ${effectiveSourceBal.toLocaleString()} ชิ้น ซึ่งไม่พอย้ายจำนวน ${meta.qty.toLocaleString()} ชิ้น`
          );
        }
      }

      if (!hasIn) {
        const movements: Omit<StockMovement, "movement_id" | "created_at">[] = [];

        if (allocations.length > 0) {
          allocations.forEach((alloc, idx) => {
            movements.push({
              document_id: doc.document_id,
              product_id: meta.product_id,
              warehouse_id: meta.from_warehouse_id,
              location_id: alloc.location_id.trim(),
              qty_change: -Number(alloc.qty),
              movement_type: "TRANSFER_OUT",
              idempotency_key: `${meta.idempotency_key || doc.document_id}-out-${idx}`,
              created_by: executorId,
            });
          });
        } else {
          movements.push({
            document_id: doc.document_id,
            product_id: meta.product_id,
            warehouse_id: meta.from_warehouse_id,
            location_id: finalFromLocId,
            qty_change: -meta.qty,
            movement_type: "TRANSFER_OUT",
            idempotency_key: `${meta.idempotency_key || doc.document_id}-out`,
            created_by: executorId,
          });
        }

        movements.push({
          document_id: doc.document_id,
          product_id: meta.product_id,
          warehouse_id: meta.to_warehouse_id,
          location_id: finalToLocId,
          qty_change: meta.qty,
          movement_type: "TRANSFER_IN",
          idempotency_key: `${meta.idempotency_key || doc.document_id}-in`,
          created_by: executorId,
        });

        const created = await repo.movements.batchCreate(movements);
        await repo.stockSummary.applyChanges(
          created.map((m: StockMovement) => ({
            productId: m.product_id,
            warehouseId: m.warehouse_id,
            locationId: m.location_id,
            delta: m.qty_change,
          }))
        );

        if (repo.warehouseSync) {
          const finalProductSync = {
            sku: prodObj.sku,
            barcode: prodObj.barcode || prodObj.sku,
            product_name: prodObj.product_name,
            category: prodObj.category || "ทั่วไป",
            base_unit: prodObj.base_unit || "ชิ้น",
            supplier: prodObj.supplier || "ย้ายสินค้าเข้า",
          };

          // Safely execute Google Sheets Deduct + Add + Document status update
          const deductTasks = (allocations.length > 0 ? allocations : [{ location_id: finalFromLocId, qty: meta.qty }]).map(
            (alloc) =>
              repo
                .warehouseSync!.syncDeduct(meta.from_warehouse_id, prodObj.sku, alloc.qty, alloc.location_id)
                .catch((err) => {
                  console.error("[completeTransfer] syncDeduct error:", err);
                  return null;
                })
          );

          const addTask = repo.warehouseSync
            .syncAdd(meta.to_warehouse_id, finalProductSync, meta.qty, finalToLocId)
            .catch((err) => {
              console.error("[completeTransfer] syncAdd error:", err);
              return null;
            });

          const statusUpdateTask = repo.documents.updateStatus(doc.document_id, "COMPLETED").catch((err) => {
            console.error("[completeTransfer] updateStatus error:", err);
          });

          await Promise.all([...deductTasks, addTask, statusUpdateTask]);
        } else {
          await repo.documents.updateStatus(doc.document_id, "COMPLETED").catch(() => {});
        }
      } else {
        await repo.documents.updateStatus(doc.document_id, "COMPLETED").catch(() => {});
      }

      meta.from_location_id = finalFromLocId;
      if (allocations.length > 0) meta.source_allocations = allocations;
      meta.to_location_id = finalToLocId;
      meta.completed_at = new Date().toISOString();
      meta.completed_by = executorId;
      if (userName) {
        meta.completed_by_name = userName;
      }
      if (!meta.moved_by || meta.moved_by === "พนักงาน" || meta.moved_by === "รอดำเนินการ" || meta.moved_by === "-") {
        if (userName || executorId) {
          meta.moved_by = userName || executorId;
          meta.assigned_to_name = userName || executorId;
        }
      }
      meta.from_warehouse_name = getWarehouseName(meta.from_warehouse_id);
      meta.to_warehouse_name = getWarehouseName(meta.to_warehouse_id);
      meta.express_tag = "ย้ายสินค้าเข้า Express";
      meta.express_status = "PENDING";
      // สถานะ Express เก็บระดับรายรายการด้วย (เริ่มที่รอนำเข้า) —
      // กดนำเข้าทีละรายการที่หน้า Express จะได้ไม่พากันทั้งเอกสาร
      if (prodObj.sku) {
        meta.express_items = { [cleanExpressCode(prodObj.sku)]: "PENDING" };
      }

      // Automatically record into Google Sheets Tab: "ย้ายสินค้าเข้าExpress" & "เบิกสินค้าเข้าExpress"
      try {
        const routeName = `${meta.from_warehouse_name || "โกดัง 1"} -> ${meta.to_warehouse_name || "โกดัง 2"}`;
        // วันที่ตามเวลาไทย — เดิมใช้ UTC ทำให้รายการก่อน 07:00 น. ตกเป็นวันก่อนหน้าแล้วหลุดกรอง "วันนี้"
        const transferDate = todayBangkokIsoDate();
        const expressRow = [
          prodObj.sku || "",
          finalToLocId || finalFromLocId || "A1",
          doc.document_no || doc.document_id,
          routeName,
          transferDate,
          prodObj.product_name || prodObj.sku || "",
          "รอนำเข้า Express",
          meta.qty,
          prodObj.barcode || prodObj.sku || "",
        ];
        const expressIssueRow = [
          prodObj.sku || "",
          finalFromLocId || "A1",
          doc.document_no || doc.document_id,
          meta.from_warehouse_name || "โกดัง 1",
          transferDate,
          prodObj.product_name || prodObj.sku || "",
          "รอนำเข้า Express",
          meta.qty,
          prodObj.barcode || prodObj.sku || "",
        ];
        // await จริงและจดผลลง note — เดิม fire-and-forget ทำให้แถว Express หายเงียบ ๆ
        // เมื่อ append ล้ม (quota/network) โดยเอกสารยังคิดว่าเขียนแล้ว
        const appendWithResult = async (sheetName: string, rows: any[][]) => {
          try {
            await appendRows(sheetName, rows);
            return null as string | null;
          } catch (err) {
            console.warn(`[completeTransfer] appendRows to ${sheetName} failed:`, err);
            return err instanceof Error ? err.message : String(err);
          }
        };
        const transferErr = await appendWithResult(SHEETS.EXPRESS_TRANSFER, [expressRow]);
        const issueErr = await appendWithResult(SHEETS.EXPRESS_ISSUE, [expressIssueRow]);
        meta.express_sheet_synced = !transferErr && !issueErr;
        if (!meta.express_sheet_synced) {
          meta.express_sheet_error = [transferErr, issueErr].filter(Boolean).join(" | ");
          meta.express_sheet_failed_at = new Date().toISOString();
        }
      } catch (sheetErr) {
        meta.express_sheet_synced = false;
        meta.express_sheet_error = sheetErr instanceof Error ? sheetErr.message : String(sheetErr);
        meta.express_sheet_failed_at = new Date().toISOString();
        console.warn("[completeTransfer] Auto-append to Express sheets warning:", sheetErr);
      }

      return { ...doc, status: "COMPLETED", note: JSON.stringify(meta) };
    },
  });
}

export async function cancelTransfer(
  deps: StockUseCaseDeps,
  docId: string,
  note?: string,
  userId?: string,
  userRole?: string,
  warehouseAccess?: string | string[]
): Promise<Document> {
  if (userRole === "VIEWER" || userRole === "STAFF" || userRole === "WAREHOUSE_STAFF") {
    throw new UnauthorizedStockOperationError("พนักงานไม่มีสิทธิ์ในการยกเลิกหรือลบใบย้ายสินค้า (เฉพาะผู้ดูแลระบบ)");
  }

  const doc =
    (await deps.repo.documents.findById(docId)) ||
    (await deps.repo.documents.findByNo(docId));
  if (!doc) throw new StockNotFoundError("ไม่พบใบย้ายสินค้า");
  if (doc.document_type !== "TRANSFER") {
    throw new InvalidTransferStateError("เอกสารนี้ไม่ใช่ใบย้ายสินค้า");
  }

  // Idempotent cancel check
  if (doc.status === "CANCELLED") {
    return doc;
  }

  if (doc.status === "COMPLETED") {
    throw new InvalidTransferStateError("ไม่สามารถยกเลิกใบย้ายสินค้าที่เสร็จสมบูรณ์แล้วได้ (กรุณาใช้การกลับยอด)");
  }

  let meta: {
    from_warehouse_id?: string;
    to_warehouse_id?: string;
    from_location_id?: string;
    to_location_id?: string;
    product_id?: string;
    qty?: number;
    idempotency_key?: string;
  } = {};

  if (doc.note && typeof doc.note === "string" && doc.note.startsWith("{")) {
    try {
      meta = JSON.parse(doc.note);
    } catch {}
  }

  // Normalize warehouse ids with the same mechanism as completeTransfer so that
  // approve vs cancel fired concurrently always compute identical lock keys (BUG-C6).
  const rawFromWh = meta.from_warehouse_id || (doc as any).from_warehouse_id || (doc as any).warehouse_id || "wh-01";
  const rawToWh = meta.to_warehouse_id || (doc as any).to_warehouse_id || "wh-02";
  const fromWh = normalizeWarehouseId(rawFromWh);
  const toWh = normalizeWarehouseId(rawToWh);

  // Same location selection pattern as completeTransfer's finalFromLocId/finalToLocId
  // (no caller-supplied locations/allocations here, so the chain reduces to meta + default)
  const finalFromLocId = (meta.from_location_id || "A1").trim();
  const finalToLocId = (meta.to_location_id || "A1").trim();

  // Warehouse authorization check: canceler MUST have source warehouse access (unless ADMIN or APPROVER)
  if (userRole && userRole !== "ADMIN" && userRole !== "APPROVER" && warehouseAccess !== undefined) {
    const hasFrom = hasWarehouseAccess(warehouseAccess, fromWh);
    if (!hasFrom) {
      throw new UnauthorizedStockOperationError("คุณไม่มีสิทธิ์ในโกดังต้นทางสำหรับเอกสารใบย้ายสินค้านี้");
    }
  }

  return executeAtomicOperation({
    repo: deps.repo,
    operationType: "TRANSFER_CANCEL",
    idempotencyKey: `cancel-transfer-${doc.document_id}`,
    actorId: userId || "system",
    actorRole: userRole || "STAFF",
    lockKeys: [
      formatStockLockKey(fromWh, finalFromLocId, meta.product_id || "unknown"),
      formatStockLockKey(toWh, finalToLocId, meta.product_id || "unknown")
    ],
    auditAction: "STOCK_TRANSFER_CANCEL",
    warehouseId: fromWh,
    payload: { docId, note },
    execute: async ({ repo }) => {
      // Re-check document status before executing reversal
      const freshDoc =
        (await repo.documents.findById(doc.document_id)) ||
        (await repo.documents.findByNo(doc.document_id));
      if (freshDoc && freshDoc.status === "CANCELLED") {
        return freshDoc;
      }
      if (freshDoc && freshDoc.status === "COMPLETED") {
        throw new InvalidTransferStateError("ไม่สามารถยกเลิกใบย้ายสินค้าที่เสร็จสมบูรณ์แล้วได้ (กรุณาใช้การกลับยอด)");
      }

      const existingMovements = await repo.movements.findByDocumentId(doc.document_id);
      if (existingMovements.length > 0) {
        const { reverseStock } = await import("./reverse-stock");
        await reverseStock(deps, {
          original_document_id: doc.document_id,
          note: note || "ยกเลิกโดยผู้ใช้",
          idempotency_key: `cancel-transfer-reversal-${doc.document_id}`,
          user_id: userId || "system",
          role: userRole || "STAFF",
        });
      }

      await repo.documents.updateStatus(doc.document_id, "CANCELLED");

      return { ...doc, status: "CANCELLED" };
    }
  });
}


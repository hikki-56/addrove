import { getRepository } from "@/server/repositories";
import { withStorageTransaction } from "@/server/storage-transaction";
import type { CreateProductInput } from "@/types/api";
import { todayBangkokIsoDate } from "@/lib/express-status-utils";
import type { IStockRepository } from "@/server/repositories/interfaces";
import type { Product } from "@/types/models";

type StockCreator = { id: string; name: string; role: string };

export async function recordOpeningStock(repo: IStockRepository, product: Product, warehouseId: string, locationId: string,
    qty: number, actor: Pick<StockCreator, "id" | "name">) {
    const doc = await repo.documents.create({
        document_type: "OPENING",
        document_date: todayBangkokIsoDate(),
        reference_no: product.sku,
        status: "POSTED",
        note: JSON.stringify({ warehouse_id: warehouseId, lines: [{ product_id: product.product_id, location_id: locationId, qty }] }),
        created_by: actor.id,
        created_by_name: actor.name,
    });
    await repo.movements.batchCreate([{ document_id: doc.document_id, product_id: product.product_id, warehouse_id: warehouseId, location_id: locationId, qty_change: qty, movement_type: "OPENING", idempotency_key: `opening-${doc.document_id}`, created_by: actor.id }]);
    await repo.stockSummary.applyChanges([{ productId: product.product_id, warehouseId, locationId, delta: qty }]);
    return doc;
}

/** Master data and initial inventory must commit together. Staff stock awaits approval. */
export async function createProductWithStock(input: CreateProductInput, actor: StockCreator) {
    return withStorageTransaction(async () => {
        const repo = getRepository();
        const product = await repo.products.create(input);
        const qty = input.initial_quantity ?? 0;
        const warehouseId = input.warehouse_id || "wh-1";
        const defaultLocation = (await repo.locations.findAll(warehouseId)).find(location => location.active && location.location_code === "14A1");
        const locationId = defaultLocation?.location_id || "";
        if (qty > 0 && actor.role === "ADMIN") {
            await recordOpeningStock(repo, product, warehouseId, locationId, qty, actor);
        } else if (qty > 0) {
            await repo.documents.create({
                document_type: "RECEIVE", document_date: todayBangkokIsoDate(), reference_no: product.sku, status: "PENDING",
                note: JSON.stringify({ warehouse_id: warehouseId, lines: [{ product_id: product.product_id, location_id: locationId, qty }] }),
                created_by: actor.id, created_by_name: actor.name,
            });
        } else if (actor.role === "ADMIN") {
            await repo.stockSummary.applyChanges([{ productId: product.product_id, warehouseId, locationId, delta: 0 }]);
        }
        return product;
    });
}

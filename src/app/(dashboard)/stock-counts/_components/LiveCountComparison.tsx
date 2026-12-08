import { useEffect, useState } from "react";
import { addCountQuantity, countComparisonLabel, productTotals } from "@/lib/count-comparison";
import { errorText, getCount } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import { SolarAltArrowDown } from "@/components/icons";
import { M3Banner, M3ErrorBanner, M3StatTile } from "@/components/ui/m3";
import type { ProductComparison, ScannedCountProduct } from "@/types/count-round";

export const mismatchStyle = "rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800";
export const matchStyle = "rounded-lg border border-green-300 bg-green-50 px-3 py-2 text-sm font-semibold text-green-800";

export default function LiveCountComparison({ warehouse, product, quantity, expandShelves = false }: {
  warehouse: string; product: ScannedCountProduct; quantity: string; expandShelves?: boolean;
}) {
  const [data, setData] = useState<ProductComparison>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function refresh() {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const next = await getCount<ProductComparison>({ warehouse, compare: product.product_id }, controller.signal);
        setData(next); setError("");
      } catch (e) { if (!controller.signal.aborted) setError(errorText(e)); }
      finally { loading = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [warehouse, product.product_id]);
  if (error) return <M3ErrorBanner message={`โหลดข้อมูลเทียบยอดไม่สำเร็จ · ${error}`} />;
  if (!data) return <p role="status" className="flex items-center gap-2 text-sm text-m3-grey-600">
    <span aria-hidden="true" className="inline-block size-4 animate-spin rounded-full border-2 border-m3-primary border-r-transparent" />กำลังโหลดข้อมูลเทียบยอด…
  </p>;
  if (!data.hasReference) return <p className="text-sm text-m3-grey-600">ยังไม่มีไฟล์สำหรับเทียบยอด</p>;
  const { expected, counted } = productTotals(data);
  const entered = Number(quantity);
  const valid = quantity.trim() && Number.isFinite(entered) && entered >= 0 && entered <= 99999999999.999 && entered === Number(entered.toFixed(3));
  const total = addCountQuantity(counted ?? 0, entered);
  const shelves = data.shelves.filter(row => row.shelf_code);
  const shelfList = <ul className="divide-y divide-dashed divide-[rgba(145,158,171,0.2)]">
    {shelves.map(row => <li key={row.shelf_code} className="flex items-center justify-between gap-3 py-2 text-sm">
      <span className="font-semibold tabular-nums text-m3-grey-800">{row.shelf_code}</span>
      <span className="text-right tabular-nums text-m3-grey-600">ในไฟล์ {row.expected_qty ?? "—"} · นับแล้ว {row.counted_qty ?? "—"} {product.base_unit}</span>
    </li>)}
  </ul>;
  return <section className="space-y-3" aria-label="เทียบกับไฟล์" aria-live="polite">
    <h3 className="text-sm font-bold text-m3-grey-800">ยอดรวมสินค้าทุกชั้นในโกดัง</h3>
    <div className="grid grid-cols-2 gap-2.5">
      <M3StatTile size="lg" tone="grey" label="ในไฟล์" value={expected ?? "—"} unit={expected === null ? undefined : product.base_unit} />
      <M3StatTile size="lg" tone="grey" label="นับแล้ว" value={counted ?? 0} unit={product.base_unit} />
    </div>
    {expected === null ? <M3Banner tone="info">ไม่พบสินค้านี้ในไฟล์ของโกดัง</M3Banner>
      : valid && <M3Banner tone={total === expected ? "success" : "error"} title={`หากบันทึก ยอดรวม ${total} ${product.base_unit}`}>
        {countComparisonLabel(expected, total)}
      </M3Banner>}
    {shelves.length > 0 && <>
      <div className="hidden lg:block">
        <p className="pb-1 text-xs font-semibold text-m3-grey-500">แยกตามชั้น</p>
        {shelfList}
      </div>
      <details className="group lg:hidden" open={expandShelves}>
        <summary className="flex cursor-pointer list-none items-center justify-between py-1 text-sm font-semibold text-m3-grey-600">
          ดูจำนวนแยกตามชั้น
          <SolarAltArrowDown size={16} className="transition-transform group-open:rotate-180" />
        </summary>
        {shelfList}
      </details>
    </>}
  </section>;
}

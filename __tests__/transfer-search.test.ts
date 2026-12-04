import { getTransferSearchFields, isLast4Query, matchesTransferSearch, splitHighlight } from "@/lib/transfer-search";

const base = {
  doc_no: "TRF-20261204-002",
  sku: "TP-210",
  barcode: "8851234504821",
  product_name: "เทปใสแกน 3 นิ้ว 48 มม. x 100 หลา",
  note: "",
};
const other = { doc_no: "TRF-20261203-009", sku: "GL-12", barcode: "8859876544821", product_name: "ถุงมือยางสีส้ม ไซส์ L", note: "" };
const third = { doc_no: "TRF-20261203-011", sku: "ZP-69", barcode: "8851234500035", product_name: "ถุงซิปล็อก 6x9 นิ้ว", note: "" };

describe("transfer-search", () => {
  it("เลข 4 หลักพอดี = ค้นจาก 4 ตัวท้ายของบาร์โค้ดเท่านั้น", () => {
    expect(isLast4Query(" 4821 ")).toBe(true);
    expect(isLast4Query("48211")).toBe(false);
    expect(matchesTransferSearch(base, "4821")).toBe(true);
    expect(matchesTransferSearch(other, "4821")).toBe(true);
    expect(matchesTransferSearch(third, "4821")).toBe(false);
    // 1234 อยู่กลางบาร์โค้ด ไม่ใช่ท้าย
    expect(matchesTransferSearch(base, "1234")).toBe(false);
  });

  it("คำค้นอื่น = includes ไม่สนตัวพิมพ์ ในเลขเอกสาร/SKU/บาร์โค้ด/ชื่อสินค้า", () => {
    expect(matchesTransferSearch(base, "trf-20261204")).toBe(true);
    expect(matchesTransferSearch(base, "tp-2")).toBe(true);
    expect(matchesTransferSearch(base, "885123450")).toBe(true);
    expect(matchesTransferSearch(base, "เทปใส")).toBe(true);
    expect(matchesTransferSearch(base, "ถุงมือ")).toBe(false);
    expect(matchesTransferSearch(base, "   ")).toBe(true);
  });

  it("ฟิลด์ว่างจะใช้ค่าจาก note", () => {
    const t = { doc_no: "TRF-1", sku: "", barcode: "-", product_name: "สินค้า", note: JSON.stringify({ sku: "NOTE-SKU", barcode: "9990001234" }) };
    expect(getTransferSearchFields(t)).toMatchObject({ sku: "NOTE-SKU", barcode: "9990001234" });
    expect(matchesTransferSearch(t, "1234")).toBe(true);
    expect(matchesTransferSearch(t, "note-sku")).toBe(true);
  });

  it("ไฮไลต์: เลข 4 หลักเฉพาะ 4 ตัวท้าย, อย่างอื่นทุกตำแหน่งที่ตรง", () => {
    expect(splitHighlight("8851234504821", "4821")).toEqual([
      { text: "885123450", match: false },
      { text: "4821", match: true },
    ]);
    expect(splitHighlight("8851234504821", "1234")).toEqual([{ text: "8851234504821", match: false }]);
    expect(splitHighlight("TP-210 tp", "tp")).toEqual([
      { text: "TP", match: true },
      { text: "-210 ", match: false },
      { text: "tp", match: true },
    ]);
    expect(splitHighlight("abc", "")).toEqual([{ text: "abc", match: false }]);
  });
});
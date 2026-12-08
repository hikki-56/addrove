import { countComparisonKind, countComparisonLabel } from "@/lib/count-comparison";

describe("countComparisonKind", () => {
  it.each([
    [10, 10, "match"],
    [10, 7, "short"],
    [10, 12, "over"],
    [10, null, "none"],
    [null, null, "none"],
    [null, 5, "nofile"],
    [0.3, 0.1 + 0.2, "match"],
  ] as const)("expected %s counted %s -> %s", (expected, counted, kind) => {
    expect(countComparisonKind(expected, counted)).toBe(kind);
  });

  it("agrees with countComparisonLabel on every case", () => {
    const label = { match: "ตรงกับไฟล์", none: "ยังไม่ได้นับ", nofile: "ไม่พบสินค้านี้ในไฟล์ของโกดัง" } as const;
    for (const [expected, counted] of [[10, 10], [10, null], [null, 5], [10, 7], [10, 12]] as const) {
      const kind = countComparisonKind(expected, counted);
      const text = countComparisonLabel(expected, counted);
      if (kind === "short") expect(text).toMatch(/^ขาด /);
      else if (kind === "over") expect(text).toMatch(/^เกิน /);
      else expect(text).toBe(label[kind]);
    }
  });
});

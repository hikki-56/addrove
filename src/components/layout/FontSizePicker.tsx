"use client";

import { useEffect, useState } from "react";

// ปรับขนาดตัวอักษรทั้งระบบ — เปลี่ยน font-size ของ <html> (ทุกอย่างที่เป็น rem ขยายตาม)
// จำค่าไว้ในเครื่องนี้ และสคริปต์ใน app/layout.tsx ใส่ค่าให้ก่อนหน้าแสดงผล จึงไม่กระพริบ
export const FONT_SIZE_KEY = "stockify-font-size";
export const FONT_SIZES = [
  { value: "sm", label: "เล็ก", glyph: "text-[13px]" },
  { value: "md", label: "ปกติ", glyph: "text-[16px]" },
  { value: "lg", label: "ใหญ่", glyph: "text-[19px]" },
  { value: "xl", label: "ใหญ่มาก", glyph: "text-[22px]" },
] as const;
export type FontSize = (typeof FONT_SIZES)[number]["value"];

function readStored(): FontSize {
  if (typeof window === "undefined") return "md";
  const v = window.localStorage.getItem(FONT_SIZE_KEY);
  return FONT_SIZES.some((s) => s.value === v) ? (v as FontSize) : "md";
}

function apply(size: FontSize) {
  const html = document.documentElement;
  if (size === "md") delete html.dataset.fontSize;
  else html.dataset.fontSize = size;
}

export default function FontSizePicker({ tone = "light" }: { tone?: "light" | "dark" }) {
  const [size, setSize] = useState<FontSize>("md");

  // อ่านค่าที่เก็บไว้หลัง mount (ฝั่ง server ไม่รู้ค่า)
  useEffect(() => {
    setSize(readStored());
  }, []);

  const choose = (next: FontSize) => {
    setSize(next);
    apply(next);
    try {
      if (next === "md") window.localStorage.removeItem(FONT_SIZE_KEY);
      else window.localStorage.setItem(FONT_SIZE_KEY, next);
    } catch {
      // โหมดส่วนตัวบางเบราว์เซอร์เขียน localStorage ไม่ได้ — ยังใช้ค่าได้จนปิดแท็บ
    }
  };

  const dark = tone === "dark";
  return (
    <div className="flex flex-col gap-2">
      <span id="font-size-label" className={`text-[13px] font-semibold ${dark ? "text-white/60" : "text-m3-grey-600"}`}>
        ขนาดตัวอักษร
      </span>
      <div role="radiogroup" aria-labelledby="font-size-label" className={`grid grid-cols-4 gap-1 rounded-xl p-1 ${dark ? "bg-[rgba(255,255,255,0.06)]" : "bg-m3-grey-200"}`}>
        {FONT_SIZES.map((s) => {
          const on = s.value === size;
          return (
            <button
              key={s.value}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={s.label}
              title={s.label}
              onClick={() => choose(s.value)}
              className={`grid h-10 place-items-center rounded-lg font-bold leading-none transition-colors duration-150 cursor-pointer ${s.glyph} ${
                on
                  ? dark
                    ? "bg-[rgba(173,227,63,0.16)] text-[#ADE33F]"
                    : "bg-white text-m3-grey-800 shadow-[0_1px_2px_rgba(16,24,40,0.12)]"
                  : dark
                    ? "text-white/55 hover:text-white"
                    : "text-m3-grey-500 hover:text-m3-grey-800"
              }`}
            >
              ก
            </button>
          );
        })}
      </div>
    </div>
  );
}

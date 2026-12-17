import type { Metadata, Viewport } from "next";
import "./globals.css";
import Script from "next/script";
import { fontVariables } from "./fonts";
import { SessionProvider } from "next-auth/react";
import { auth } from "@/server/auth";
import { ThemeProvider } from "@/context/ThemeProvider";
import { TabAuthProvider } from "@/context/TabAuthContext";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { Analytics } from "@vercel/analytics/next";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Stockify — ระบบจัดการสต็อกสินค้าและตำแหน่งจัดเก็บ",
  description: "ระบบจัดการคลังสินค้าอัจฉริยะ ติดตามสต็อก ตำแหน่งจัดเก็บ และการเคลื่อนไหวสินค้าแบบเรียลไทม์",
};

// สคริปต์คงที่ (ไม่มีข้อมูลจากผู้ใช้ปนในโค้ด) — อ่านค่าที่เลือกไว้แล้วใส่ data-font-size ให้ <html>
const FONT_SIZE_BOOT = `try{var v=localStorage.getItem("stockify-font-size");if(v==="sm"||v==="lg"||v==="xl")document.documentElement.dataset.fontSize=v}catch(e){}`;

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let session = null;
  try {
    session = await auth();
  } catch {
    session = null;
  }
  return (
    <html lang="th" className={`light ${fontVariables}`} data-theme="light" suppressHydrationWarning>
      <body className="font-thai antialiased" suppressHydrationWarning>
        {/* ใส่ขนาดตัวอักษรที่ผู้ใช้เลือกไว้ (FontSizePicker) ก่อน hydrate เพื่อไม่ให้ตัวอักษรกระโดด */}
        <Script id="font-size-boot" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: FONT_SIZE_BOOT }} />
        <SessionProvider session={session}>
          <TabAuthProvider>
            <ThemeProvider>
              {children}
            </ThemeProvider>
          </TabAuthProvider>
        </SessionProvider>
        <SpeedInsights />
        <Analytics />
      </body>
    </html>
  );
}

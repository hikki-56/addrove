import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  ...(process.env.STOCKIFY_E2E === "1" ? {
    distDir: ".next-e2e",
    typescript: { tsconfigPath: ".tmp-e2e/tsconfig.json" },
    experimental: { turbopackFileSystemCacheForBuild: false, cpus: 2 },
  } : {}),
  // Server components can import googleapis (server-only)
  // pdf-parse (pdf.js) ใช้ dynamic import ภายใน — ห้ามให้ webpack bundle
  serverExternalPackages: ["googleapis", "bcryptjs", "pdf-parse"],
  allowedDevOrigins: [
    "192.168.1.40",
    "192.168.1.40:3000",
    "192.168.1.54",
    "192.168.1.54:3000",
    "192.168.1.44",
    "192.168.1.44:3000",
    "localhost:3000",
    "127.0.0.1:3000",
    "0.0.0.0:3000",
  ],
};

export default nextConfig;

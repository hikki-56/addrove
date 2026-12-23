type ScannerModule = typeof import("html5-qrcode");

let scannerModule: Promise<ScannerModule> | null = null;

/** เบราว์เซอร์ที่เปิดกล้องได้แต่ไม่มี BarcodeDetector ในตัว เช่น Safari บน iOS */
function needsVideoScanner(): boolean {
  return (
    typeof window !== "undefined" &&
    !("BarcodeDetector" in window) &&
    typeof WebAssembly !== "undefined" &&
    Boolean(globalThis.navigator?.mediaDevices?.getUserMedia)
  );
}

async function importScannerModule(): Promise<ScannerModule> {
  const library = await import("html5-qrcode");
  if (!needsVideoScanner()) return library;
  try {
    const { VideoBarcodeScanner, prepareVideoDecoder } = await import("./video-barcode-scanner");
    await prepareVideoDecoder();
    return {
      ...library,
      Html5Qrcode: VideoBarcodeScanner as unknown as ScannerModule["Html5Qrcode"],
    };
  } catch (error) {
    // โหลดตัวถอดรหัสไม่สำเร็จ ยังสแกนได้ด้วยตัวเดิม
    console.warn("WebAssembly scanner unavailable:", error);
    return library;
  }
}

/** Share the decoder download across scanner instances and allow retry after failure. */
export function loadCameraScanner() {
  scannerModule ??= importScannerModule().catch((error: unknown) => {
    scannerModule = null;
    throw error;
  });
  return scannerModule;
}

import { readFileSync } from "node:fs";
import { ZXING_WASM_URL } from "@/client/video-barcode-scanner";
import { isPublicPath } from "@/lib/public-paths";

it("serves the same wasm file as the installed decoder", () => {
  const served = readFileSync(`public${ZXING_WASM_URL}`);
  const installed = readFileSync("node_modules/zxing-wasm/dist/reader/zxing_reader.wasm");
  expect(served.equals(installed)).toBe(true);
});

it("lets signed-out guest scanners download the decoder", () => {
  expect(isPublicPath(ZXING_WASM_URL)).toBe(true);
});

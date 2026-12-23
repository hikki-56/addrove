/**
 * ตัวสแกนสำหรับเบราว์เซอร์ที่ไม่มี BarcodeDetector ในตัว (เช่น Safari บน iOS)
 *
 * html5-qrcode ย่อภาพกล้องเหลือเท่าขนาดที่แสดงบนจอก่อนถอดรหัส ทำให้แท่งบาร์โค้ดเบลอ
 * ตัวนี้อ่านจากพิกเซลจริงของกล้องและถอดรหัสด้วย ZXing-C++ (WebAssembly)
 * เมธอดมีรูปแบบเดียวกับส่วนของ Html5Qrcode ที่ CameraBarcodeScannerModal ใช้
 */

/** ไฟล์คัดลอกจาก node_modules/zxing-wasm/dist/reader — มีเทสต์ตรวจว่าตรงกัน */
export const ZXING_WASM_URL = "/vendor/zxing_reader.wasm";

const FORMATS = ["ean_13", "code_128", "ean_8", "qr_code", "upc_a", "upc_e", "code_39"] as const;
const MAX_DECODE_WIDTH = 1600;

type Detector = { detect(source: HTMLCanvasElement): Promise<Array<{ rawValue: string }>> };
let detectorClass: (new (options: { formats: typeof FORMATS[number][] }) => Detector) | null = null;

/** โหลดและเตรียมตัวถอดรหัส ให้พังตั้งแต่ตอนนี้ถ้าโหลดไฟล์ .wasm ไม่ได้ */
export async function prepareVideoDecoder(): Promise<void> {
  if (detectorClass) return;
  const { BarcodeDetector, prepareZXingModule } = await import("barcode-detector/ponyfill");
  await prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? ZXING_WASM_URL : prefix + path),
    },
    fireImmediately: true,
  });
  detectorClass = BarcodeDetector;
}

interface VideoScanConfig {
  fps?: number;
  qrbox: (viewfinderWidth: number, viewfinderHeight: number) => { width: number; height: number };
  videoConstraints?: MediaTrackConstraints;
}

type TorchSettings = MediaTrackSettings & { torch?: boolean };

export class VideoBarcodeScanner {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  isScanning = false;

  constructor(private readonly elementId: string) {}

  async start(
    camera: MediaTrackConstraints,
    config: VideoScanConfig,
    onSuccess: (decodedText: string) => void,
    onFrameError?: (message: string) => void,
  ): Promise<void> {
    await prepareVideoDecoder();
    const detector = new detectorClass!({ formats: [...FORMATS] });
    const root = document.getElementById(this.elementId);
    if (!root) throw new Error("Scanner element not found");

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(config.videoConstraints ?? camera),
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });

    try {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.style.width = "100%";
      video.srcObject = stream;
      root.appendChild(video);
      this.stream = stream;
      this.video = video;
      await video.play();
    } catch (error) {
      this.release();
      this.clear();
      throw error;
    }

    this.isScanning = true;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const delay = 1000 / (config.fps || 10);

    const scanFrame = async () => {
      const video = this.video;
      if (!this.isScanning || !video || !context) return;
      const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
      if (videoWidth && videoHeight && clientWidth && clientHeight) {
        const box = config.qrbox(clientWidth, clientHeight);
        const sourceWidth = videoWidth * Math.min(1, box.width / clientWidth);
        const sourceHeight = videoHeight * Math.min(1, box.height / clientHeight);
        const scale = Math.min(1, MAX_DECODE_WIDTH / sourceWidth);
        canvas.width = Math.round(sourceWidth * scale);
        canvas.height = Math.round(sourceHeight * scale);
        context.drawImage(
          video,
          (videoWidth - sourceWidth) / 2,
          (videoHeight - sourceHeight) / 2,
          sourceWidth,
          sourceHeight,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        try {
          const [result] = await detector.detect(canvas);
          if (result && this.isScanning) onSuccess(result.rawValue);
        } catch (error) {
          onFrameError?.(String(error));
        }
      }
      if (this.isScanning) this.timer = setTimeout(() => void scanFrame(), delay);
    };
    void scanFrame();
  }

  async stop(): Promise<void> {
    this.release();
  }

  clear(): void {
    this.video?.remove();
    this.video = null;
  }

  getRunningTrackCapabilities(): MediaTrackCapabilities {
    return this.track().getCapabilities?.() ?? {};
  }

  getRunningTrackCameraCapabilities() {
    const track = this.track();
    return {
      torchFeature: () => ({
        isSupported: () => "torch" in (track.getCapabilities?.() ?? {}),
        value: (): boolean | null => (track.getSettings() as TorchSettings).torch ?? null,
        apply: (torch: boolean) => track.applyConstraints({ advanced: [{ torch } as MediaTrackConstraintSet] }),
      }),
    };
  }

  private track(): MediaStreamTrack {
    const track = this.stream?.getVideoTracks()[0];
    if (!track) throw new Error("Camera is not running");
    return track;
  }

  private release(): void {
    this.isScanning = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}

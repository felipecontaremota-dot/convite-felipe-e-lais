import { BarcodeDetector as LocalDetector } from "barcode-detector/ponyfill";
export interface QrDetector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
// Same native BarcodeDetector/ZXing polyfill already used by Expo Camera web.
// Pass the video at its intrinsic resolution; no CSS-size canvas, crop, image upload or filters.
export async function createQrDetector(): Promise<QrDetector> {
  const Native = (
    globalThis as unknown as {
      BarcodeDetector?: {
        new (o: { formats: string[] }): QrDetector;
        getSupportedFormats?: () => Promise<string[]>;
      };
    }
  ).BarcodeDetector;
  if (Native) {
    try {
      if (
        !Native.getSupportedFormats ||
        (await Native.getSupportedFormats()).includes("qr_code")
      )
        return new Native({ formats: ["qr_code"] });
    } catch {
      /* existing local WASM fallback */
    }
  }
  return new LocalDetector({ formats: ["qr_code"] });
}

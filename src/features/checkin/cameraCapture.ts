// Browser capture only. No frames, QR values, credentials or persistent device IDs.
type FocusCaps = MediaTrackCapabilities & {
  focusMode?: string[];
  zoom?: { min: number; max: number };
};
type FocusSettings = MediaTrackSettings & {
  focusMode?: string;
  exposureMode?: string;
  zoom?: number;
};
type FocusSet = MediaTrackConstraintSet & { focusMode?: string };
export type CameraDevice = Pick<MediaDeviceInfo, "deviceId" | "label" | "kind">;
export interface CameraDiagnostic {
  requested: {
    facingMode: string;
    width: number;
    height: number;
    frameRate: number;
    manualSelection: boolean;
  };
  camera: string;
  effective: {
    width?: number;
    height?: number;
    frameRate?: number;
    facingMode?: string;
    focusMode?: string;
    zoom?: number;
    exposureMode?: string;
  };
  focusModes: string[];
  zoomRange?: { min: number; max: number };
  issues: string[];
  starts: number;
}
export const cameraPreference = {
  facingMode: "environment",
  width: 1280,
  height: 720,
  frameRate: 24,
};
export function captureConstraints(deviceId?: string): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      ...(deviceId
        ? { deviceId: { exact: deviceId } }
        : { facingMode: { ideal: "environment" } }),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 24 },
    },
  };
}
function lensScore(label: string) {
  const s = label.toLowerCase();
  if (/front|frontal|facetime|user/.test(s)) return -100;
  if (!/back|rear|environment|traseir|trasera|arrière|rück/.test(s)) return 0;
  let score = 10;
  if (/ultra|tele|macro|depth|profundidade|0[.,]5/.test(s)) score -= 30;
  if (/main|primary|principal|wide|1x/.test(s)) score += 5;
  return score;
}
// Labels are hints, never proof of optical identity. Keep the browser choice on ties/unknown labels.
export function preferredRear(devices: CameraDevice[], current?: string) {
  const cameras = devices.filter((d) => d.kind === "videoinput" && d.deviceId);
  const selected = cameras.find((d) => d.deviceId === current);
  const best = cameras.reduce<CameraDevice | undefined>(
    (a, b) => (!a || lensScore(b.label) > lensScore(a.label) ? b : a),
    undefined,
  );
  return best &&
    lensScore(best.label) > 0 &&
    lensScore(best.label) > lensScore(selected?.label || "")
    ? best.deviceId
    : undefined;
}
export const stopCamera = (stream: MediaStream | null) =>
  stream?.getTracks().forEach((t) => t.stop());
export class CameraCapture {
  private stream: MediaStream | null = null;
  private revision = 0;
  private disposed = false;
  private chain: Promise<void> = Promise.resolve();
  private starts = 0;
  constructor(
    private media: Pick<MediaDevices, "getUserMedia" | "enumerateDevices">,
    private events: {
      stream: (s: MediaStream | null) => void;
      devices: (d: CameraDevice[]) => void;
      diagnostic: (d: CameraDiagnostic) => void;
      error: (name: string) => void;
    },
  ) {}
  start(deviceId?: string) {
    const revision = ++this.revision;
    this.chain = this.chain
      .catch(() => undefined)
      .then(async () => {
        if (this.disposed || revision !== this.revision) return;
        this.stopActive();
        let stream: MediaStream | null = null;
        const issues: string[] = [];
        const alive = () => !this.disposed && revision === this.revision;
        const acquire = async (id?: string) => {
          this.starts++;
          try {
            return await this.media.getUserMedia(captureConstraints(id));
          } catch (e) {
            if (
              id ||
              !["OverconstrainedError", "ConstraintNotSatisfiedError"].includes(
                (e as Error).name,
              )
            )
              throw e;
            issues.push("preferred_resolution_rejected");
            this.starts++;
            return this.media.getUserMedia({
              audio: false,
              video: { facingMode: { ideal: "environment" } },
            });
          }
        };
        try {
          stream = await acquire(deviceId);
          if (!alive()) {
            stopCamera(stream);
            return;
          }
          let devices: CameraDevice[] = [];
          try {
            devices = (await this.media.enumerateDevices()).filter(
              (d) => d.kind === "videoinput",
            );
          } catch {
            issues.push("enumeration_unavailable");
          }
          if (!alive()) {
            stopCamera(stream);
            return;
          }
          this.events.devices(devices);
          const current = stream.getVideoTracks()[0]?.getSettings().deviceId;
          const preferred = deviceId
            ? undefined
            : preferredRear(devices, current);
          if (preferred && preferred !== current) {
            stopCamera(stream);
            stream = null;
            try {
              stream = await acquire(preferred);
            } catch {
              issues.push("automatic_lens_unavailable");
              if (alive()) stream = await acquire();
            }
          }
          if (!stream || !alive()) {
            stopCamera(stream);
            return;
          }
          const track = stream.getVideoTracks()[0];
          if (!track) throw Error("NoVideoTrack");
          let caps: FocusCaps = {};
          try {
            caps = (track.getCapabilities?.() as FocusCaps) || {};
          } catch {
            issues.push("capabilities_unavailable");
          }
          const focusModes = Array.isArray(caps.focusMode)
            ? caps.focusMode
            : [];
          if (
            focusModes.includes("continuous") &&
            typeof track.applyConstraints === "function"
          ) {
            try {
              await track.applyConstraints({
                advanced: [{ focusMode: "continuous" } as FocusSet],
              });
            } catch {
              issues.push("continuous_focus_rejected");
            }
          }
          if (!alive()) {
            stopCamera(stream);
            return;
          }
          const settings = track.getSettings() as FocusSettings;
          this.stream = stream;
          track.addEventListener?.(
            "ended",
            () => {
              if (alive() && this.stream === stream) {
                this.stopActive();
                this.events.error("NotReadableError");
              }
            },
            { once: true },
          );
          this.events.diagnostic({
            requested: { ...cameraPreference, manualSelection: !!deviceId },
            camera:
              track.label ||
              devices.find((d) => d.deviceId === settings.deviceId)?.label ||
              "Câmera",
            effective: {
              width: settings.width,
              height: settings.height,
              frameRate: settings.frameRate,
              facingMode: settings.facingMode,
              focusMode: settings.focusMode,
              zoom: settings.zoom,
              exposureMode: settings.exposureMode,
            },
            focusModes,
            zoomRange: caps.zoom
              ? { min: caps.zoom.min, max: caps.zoom.max }
              : undefined,
            issues,
            starts: this.starts,
          });
          this.events.stream(stream);
        } catch (e) {
          stopCamera(stream);
          if (alive()) this.events.error((e as Error).name || "CameraError");
        }
      });
    return this.chain;
  }
  private stopActive() {
    stopCamera(this.stream);
    this.stream = null;
    this.events.stream(null);
  }
  stop() {
    this.revision++;
    this.stopActive();
  }
  dispose() {
    this.disposed = true;
    this.stop();
  }
}

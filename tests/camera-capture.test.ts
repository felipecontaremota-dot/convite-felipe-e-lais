import { describe, it, expect, vi } from "vitest";
import {
  CameraCapture,
  captureConstraints,
  preferredRear,
} from "../src/features/checkin/cameraCapture";
const device = (id: string, label: string) => ({
  deviceId: id,
  label,
  kind: "videoinput" as const,
});
function fixture(focus: string[] | null = ["manual", "continuous"]) {
  let active = 0,
    maxActive = 0;
  const streams: any[] = [];
  const make = (id = "main") => {
    active++;
    maxActive = Math.max(maxActive, active);
    let stopped = false;
    const settings: any = {
      deviceId: id,
      groupId: "PRIVATE-GROUP",
      width: 1280,
      height: 720,
      frameRate: 24,
      facingMode: "environment",
      focusMode: "manual",
      zoom: 1,
    };
    const track: any = {
      label: id === "ultra" ? "Back ultra wide" : "Back main wide",
      getSettings: () => ({ ...settings }),
      getCapabilities: focus
        ? () => ({ focusMode: focus, zoom: { min: 1, max: 8 } })
        : undefined,
      applyConstraints: vi.fn(async (c: any) => {
        settings.focusMode = c.advanced?.[0]?.focusMode || settings.focusMode;
      }),
      stop: vi.fn(() => {
        if (!stopped) {
          active--;
          stopped = true;
        }
      }),
    };
    const stream: any = {
      getTracks: () => [track],
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
    };
    streams.push({ stream, track });
    return stream;
  };
  const media: any = {
    getUserMedia: vi.fn(async (c: any) =>
      make(c.video?.deviceId?.exact || "main"),
    ),
    enumerateDevices: vi.fn(async () => [device("main", "Back main wide")]),
  };
  const events = {
    stream: vi.fn(),
    devices: vi.fn(),
    diagnostic: vi.fn(),
    error: vi.fn(),
  };
  const controller = new CameraCapture(media, events);
  return {
    media,
    events,
    controller,
    streams,
    make,
    active: () => active,
    max: () => maxActive,
  };
}
describe("stable browser camera capture", () => {
  it("requests rear HD preferences without mandatory resolution, zoom or exposure", () => {
    expect(captureConstraints()).toEqual({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 24 },
      },
    });
    expect((captureConstraints("runtime-id").video as any).deviceId).toEqual({
      exact: "runtime-id",
    });
  });
  it("replaces the old manual-focus outcome with continuous only when supported", async () => {
    const f = fixture();
    await f.controller.start();
    expect(f.streams[0].track.applyConstraints).toHaveBeenCalledExactlyOnceWith(
      { advanced: [{ focusMode: "continuous" }] },
    );
    expect(f.events.diagnostic.mock.calls[0]![0].effective.focusMode).toBe(
      "continuous",
    );
    f.controller.dispose();
    expect(f.active()).toBe(0);
  });
  it.each([null, ["manual"], []])(
    "leaves native focus intact without continuous capability %j",
    async (modes) => {
      const f = fixture(modes);
      await f.controller.start();
      expect(f.streams[0].track.applyConstraints).not.toHaveBeenCalled();
      expect(f.events.error).not.toHaveBeenCalled();
      f.controller.dispose();
    },
  );
  it("constraint rejection is diagnostic and never blocks a usable stream", async () => {
    const f = fixture();
    f.media.getUserMedia.mockImplementationOnce(async () => {
      const s = f.make();
      f.streams[0].track.applyConstraints.mockRejectedValue(
        Error("unsupported"),
      );
      return s;
    });
    await f.controller.start();
    expect(f.events.error).not.toHaveBeenCalled();
    expect(f.events.diagnostic.mock.calls[0]![0].issues).toContain(
      "continuous_focus_rejected",
    );
    expect(f.active()).toBe(1);
    f.controller.dispose();
  });
  it("enumerates only after permission; switches away from ultra to a labelled rear main with at most one stream", async () => {
    const f = fixture();
    f.media.getUserMedia.mockImplementation(async (c: any) =>
      f.make(c.video?.deviceId?.exact || "ultra"),
    );
    f.media.enumerateDevices.mockImplementation(async () => {
      expect(f.active()).toBe(1);
      return [
        device("front", "Front"),
        device("ultra", "Back ultra wide"),
        device("main", "Back main wide"),
      ];
    });
    await f.controller.start();
    expect(f.media.getUserMedia).toHaveBeenCalledTimes(2);
    expect(f.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(f.max()).toBe(1);
    expect(f.events.diagnostic.mock.calls[0]![0].camera).toBe("Back main wide");
    f.controller.dispose();
  });
  it("does not guess lens identity from unknown labels or reorder tied rear devices", () => {
    expect(
      preferredRear([device("a", "Camera 1"), device("b", "Camera 2")], "a"),
    ).toBeUndefined();
    expect(
      preferredRear([device("b", "Back 1"), device("a", "Back 2")], "a"),
    ).toBeUndefined();
    expect(
      preferredRear([device("f", "Front"), device("b", "Back main")], "f"),
    ).toBe("b");
  });
  it("manual selection uses the enumerated ID, stops previous capture and can reopen", async () => {
    const f = fixture();
    await f.controller.start();
    await f.controller.start("other-runtime-id");
    expect(f.streams[0].track.stop).toHaveBeenCalled();
    expect(f.media.getUserMedia.mock.calls[1]![0].video.deviceId).toEqual({
      exact: "other-runtime-id",
    });
    expect(f.max()).toBe(1);
    f.controller.stop();
    expect(f.active()).toBe(0);
    await f.controller.start();
    expect(f.active()).toBe(1);
    f.controller.dispose();
  });
  it("permission denied does not retry endlessly or open another lens", async () => {
    const f = fixture();
    f.media.getUserMedia.mockRejectedValue(
      Object.assign(Error(), { name: "NotAllowedError" }),
    );
    await f.controller.start();
    expect(f.media.getUserMedia).toHaveBeenCalledTimes(1);
    expect(f.events.error).toHaveBeenCalledWith("NotAllowedError");
    expect(f.active()).toBe(0);
    f.controller.dispose();
  });
  it("limited-resolution device falls back to rear preference without mandatory HD", async () => {
    const f = fixture();
    f.media.getUserMedia.mockRejectedValueOnce(
      Object.assign(Error(), { name: "OverconstrainedError" }),
    );
    await f.controller.start();
    expect(f.media.getUserMedia.mock.calls[1]![0]).toEqual({
      audio: false,
      video: { facingMode: { ideal: "environment" } },
    });
    expect(f.events.error).not.toHaveBeenCalled();
    f.controller.dispose();
  });
  it("enumeration and capabilities can be unavailable without blocking capture", async () => {
    const f = fixture(null);
    f.media.enumerateDevices.mockRejectedValue(Error());
    await f.controller.start();
    expect(f.active()).toBe(1);
    expect(f.events.diagnostic.mock.calls[0]![0].issues).toContain(
      "enumeration_unavailable",
    );
    f.controller.dispose();
  });
  it("late permission result after closing is stopped and never attached", async () => {
    const f = fixture();
    let release!: (s: any) => void;
    f.media.getUserMedia.mockImplementationOnce(
      () => new Promise((r) => (release = r)),
    );
    const pending = f.controller.start();
    await vi.waitFor(() => expect(typeof release).toBe("function"));
    f.controller.dispose();
    const stream = f.make();
    release(stream);
    await pending;
    expect(f.active()).toBe(0);
    expect(f.events.stream.mock.calls.some(([s]) => s === stream)).toBe(false);
  });
  it("serializes rapid camera changes while permission is pending", async () => {
    const f = fixture();
    let release!: (s: any) => void;
    f.media.getUserMedia.mockImplementationOnce(
      () => new Promise((r) => (release = r)),
    );
    const first = f.controller.start();
    await vi.waitFor(() => expect(typeof release).toBe("function"));
    const second = f.controller.start("manual");
    release(f.make());
    await Promise.all([first, second]);
    expect(f.max()).toBe(1);
    expect(f.media.getUserMedia.mock.calls[1]![0].video.deviceId.exact).toBe(
      "manual",
    );
    f.controller.dispose();
  });
  it("diagnostics exclude device/group IDs and never contain frames or scan values", async () => {
    const f = fixture();
    await f.controller.start();
    const text = JSON.stringify(f.events.diagnostic.mock.calls[0]![0]);
    expect(text).not.toContain("deviceId");
    expect(text).not.toContain("PRIVATE-GROUP");
    expect(text).not.toContain("groupId");
    expect(text).not.toContain("token");
    f.controller.dispose();
  });
});

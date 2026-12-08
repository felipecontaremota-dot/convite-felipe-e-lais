import { test, expect, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { join } from "node:path";
const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const qr = nodeRequire("qrcode").create("invalid-controlled-QR", {
  errorCorrectionLevel: "M",
});
test.use({ baseURL: "http://127.0.0.1:8081" });
async function camera(
  page: Page,
  options: { focus?: boolean; denied?: boolean; realDecoder?: boolean } = {},
) {
  await page.addInitScript(
    ({ options, matrix, size }) => {
      const state = {
        starts: 0,
        active: 0,
        max: 0,
        focus: 0,
        constraints: [] as MediaStreamConstraints[],
      };
      Object.assign(window, { __cameraFixture: state });
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async (constraints: MediaStreamConstraints) => {
            state.starts++;
            state.constraints.push(constraints);
            if (options.denied)
              throw new DOMException("denied", "NotAllowedError");
            const id =
              (
                (constraints.video as MediaTrackConstraints)
                  ?.deviceId as ConstrainDOMStringParameters
              )?.exact || "private-ultra-id";
            const canvas = document.createElement("canvas");
            canvas.width = 640;
            canvas.height = 480;
            const ctx = canvas.getContext("2d")!;
            const paint = () => {
              ctx.fillStyle = "white";
              ctx.fillRect(0, 0, 640, 480);
              if (options.realDecoder) {
                ctx.fillStyle = "black";
                for (let y = 0; y < size; y++)
                  for (let x = 0; x < size; x++)
                    if (matrix[y * size + x])
                      ctx.fillRect(180 + x * 8, 100 + y * 8, 8, 8);
              }
            };
            paint();
            const interval = setInterval(paint, 80);
            const stream = canvas.captureStream(12),
              track = stream.getVideoTracks()[0];
            Object.defineProperty(track, "label", {
              value:
                id === "private-main-id"
                  ? "Back main camera"
                  : "Synthetic camera",
            });
            state.active++;
            state.max = Math.max(state.max, state.active);
            let focus = "manual",
              stopped = false;
            const stop = track.stop.bind(track);
            track.stop = () => {
              if (!stopped) {
                stopped = true;
                state.active--;
                clearInterval(interval);
              }
              stop();
            };
            track.getSettings = () => ({
              width: 640,
              height: 480,
              frameRate: 12,
              facingMode: "environment",
              deviceId: String(id),
              focusMode: focus,
              zoom: 1,
            });
            track.getCapabilities = () => ({
              focusMode:
                options.focus === false ? [] : ["manual", "continuous"],
            });
            track.applyConstraints = async () => {
              state.focus++;
              focus = "continuous";
            };
            return stream;
          },
          enumerateDevices: async () => [
            {
              kind: "videoinput",
              deviceId: "private-front-id",
              label: "Front camera",
            },
            {
              kind: "videoinput",
              deviceId: "private-ultra-id",
              label: "Back ultra wide camera",
            },
            {
              kind: "videoinput",
              deviceId: "private-main-id",
              label: "Back main camera",
            },
          ],
        },
      });
      Object.defineProperty(window, "BarcodeDetector", {
        configurable: true,
        value: options.realDecoder
          ? undefined
          : class {
              static async getSupportedFormats() {
                return ["qr_code"];
              }
              async detect() {
                return [];
              }
            },
      });
    },
    {
      options,
      matrix: Array.from(qr.modules.data) as number[],
      size: qr.modules.size as number,
    },
  );
}
const stats = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __cameraFixture: {
            starts: number;
            active: number;
            max: number;
            focus: number;
            constraints: MediaStreamConstraints[];
          };
        }
      ).__cameraFixture,
  );
async function open(page: Page, staff = false) {
  await page.goto("/");
  await page
    .getByRole("button", {
      name: staff ? "Demo cerimonial" : "Demo noivos",
      exact: true,
    })
    .click();
  await page.goto("/dia-do-evento");
  await page.getByRole("button", { name: "Ler QR Code", exact: true }).click();
  return page.getByRole("dialog", { name: "Ler QR Code", exact: true });
}
for (const width of [320, 1280])
  test(`stable rear/main capture, switching, cleanup and reopen at ${width}px`, async ({
    page,
    browserName,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await camera(page);
    const modal = await open(page, width === 320);
    await expect(
      modal.getByText("Aponte a câmera para o QR Code individual."),
    ).toBeVisible();
    await expect.poll(async () => (await stats(page)).starts).toBe(2);
    expect(await stats(page)).toMatchObject({ active: 1, max: 1, focus: 1 });
    expect((await stats(page)).constraints[0]).toEqual({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 24 },
      },
    });
    const video = modal.locator("video");
    expect(
      await video.evaluate((v) => ({ w: v.videoWidth, h: v.videoHeight })),
    ).toEqual({ w: 640, h: 480 });
    await modal
      .getByRole("button", { name: "Diagnóstico da câmera", exact: true })
      .click();
    await expect(modal.getByText(/"camera": "Back main camera"/)).toBeVisible();
    await expect(modal.getByText(/private-main-id/)).toHaveCount(0);
    await page.waitForTimeout(700);
    expect((await stats(page)).starts).toBe(2);
    await modal
      .getByLabel("Câmera para leitura", { exact: true })
      .selectOption("private-front-id");
    await expect.poll(async () => (await stats(page)).starts).toBe(3);
    await expect(
      modal.getByText("Aponte a câmera para o QR Code individual."),
    ).toBeVisible();
    expect(await stats(page)).toMatchObject({ active: 1, max: 1, focus: 2 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `/tmp/qr-webkit-camera-${browserName}-${width}.png`,
      fullPage: true,
    });
    await modal
      .getByRole("button", {
        name: "Fechar câmera e usar busca manual",
        exact: true,
      })
      .click();
    await expect.poll(async () => (await stats(page)).active).toBe(0);
    await page
      .getByRole("button", { name: "Ler QR Code", exact: true })
      .click();
    await expect(
      page.getByText("Aponte a câmera para o QR Code individual."),
    ).toBeVisible();
    expect(await stats(page)).toMatchObject({ active: 1, max: 1 });
  });
test("camera without focus controls preserves native behavior", async ({
  page,
}) => {
  await camera(page, { focus: false });
  const modal = await open(page);
  await expect(
    modal.getByText("Aponte a câmera para o QR Code individual."),
  ).toBeVisible();
  expect(await stats(page)).toMatchObject({ active: 1, focus: 0 });
});
test("permission denied retains manual search", async ({ page }) => {
  await camera(page, { denied: true });
  const modal = await open(page);
  await expect(
    modal.getByText(/Câmera não autorizada ou indisponível/),
  ).toBeVisible();
  expect(await stats(page)).toMatchObject({ starts: 1, active: 0 });
  await modal
    .getByRole("button", {
      name: "Fechar câmera e usar busca manual",
      exact: true,
    })
    .click();
  await expect(modal).toHaveCount(0);
});
test("real ZXing decoding of video frames rejects invalid credential without check-in", async ({
  page,
}) => {
  const wasm = join(
    process.cwd(),
    "node_modules/zxing-wasm/dist/reader/zxing_reader.wasm",
  );
  await page.route(/zxing.*\.wasm/, (route) =>
    route.fulfill({ path: wasm, contentType: "application/wasm" }),
  );
  await camera(page, { realDecoder: true });
  const modal = await open(page);
  await expect(modal).toHaveCount(0);
  await expect(page.getByText(/QR Code inválido/).first()).toBeVisible();
  await expect.poll(async () => (await stats(page)).active).toBe(0);
  expect(await page.getByRole("dialog", { name: /Entrada de/ }).count()).toBe(
    0,
  );
});

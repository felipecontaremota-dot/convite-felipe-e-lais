import { test, expect, type Page } from "@playwright/test";
import { TestPostgres } from "../support/postgres";
import { ticketFixture } from "../support/ticket-fixture";
import { readSheet } from "read-excel-file/node";
import { readPdf } from "../support/pdf";
const db = new TestPostgres();
let f: ReturnType<typeof ticketFixture>;
const values = () => ({
  name: "Airbnb",
  venue_name: "AnaLu Eventos e Decorações",
  message: "Mensagem restrita.\n\nSegundo parágrafo.",
  address: "Rua restrita de teste 123",
  location_url: "https://maps.google.com/custom-after",
  gps_url: "https://waze.com/after",
  latitude: null,
  longitude: null,
  visibility: "SELECTED",
  release_at: null,
  guest_ids: [f.a.id],
});
const current = () => db.rpc(f.admin, "after_snapshot", { p_event: f.event });
const save = (data: Record<string, unknown>) =>
  db.rpc(f.admin, "after_save", {
    p_event: f.event,
    p_version: current().version,
    p_values: data,
  });
test.beforeAll(async () => {
  test.setTimeout(120000);
  await db.start();
  f = ticketFixture(db);
});
test.beforeEach(() => save(values()));
test.afterAll(() => db.stop());
async function backend(
  page: Page,
  uid: string,
  fail: boolean | "malformed" | "after" = false,
  reverseGuests = false,
) {
  const enc = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const user = {
    id: uid,
    aud: "authenticated",
    role: "authenticated",
    is_anonymous: uid === f.owner || uid === f.secondDevice,
    email: "fixture@example.test",
  };
  const session = {
    access_token: `${enc({ alg: "HS256" })}.${enc({ sub: uid, exp: Math.floor(Date.now() / 1000) + 3600, role: "authenticated" })}.fixture`,
    refresh_token: "fixture-refresh",
    token_type: "bearer",
    expires_in: 3600,
    user,
  };
  const calls: { fn: string; args: any }[] = [];
  await page.route("http://127.0.0.1:54321/**", async (route) => {
    const path = new URL(route.request().url()).pathname,
      args = route.request().postDataJSON() || {};
    try {
      let data: unknown = {};
      if (path.startsWith("/auth/"))
        data = path.endsWith("/user") ? user : session;
      else if (path.startsWith("/rest/v1/rpc/")) {
        const fn = path.split("/").at(-1)!;
        calls.push({ fn, args });
        if (fail === "after" && fn === "after_snapshot")
          throw Error("controlled After outage");
        if (fail === true && fn === "guest_activity_history")
          throw Error("controlled outage");
        data =
          fail === "malformed" && fn === "guest_activity_history"
            ? {}
            : db.rpc(uid, fn, args);
        if (reverseGuests && fn === "app_snapshot")
          (data as { guests: unknown[] }).guests.reverse();
      } else if (path === "/functions/v1/redeem-invitation") {
        const quote = (v: unknown) => `'${String(v).replaceAll("'", "''")}'`;
        data = JSON.parse(
          db
            .sql(
              `begin;set local role service_role;select redeem_invitation_tracked('${f.event}','${uid}',null,${quote(args.name)},${quote(args.pin)},'browser-fixture','iPhone',null);commit;`,
            )
            .trim(),
        );
      }
      await route.fulfill({ json: data });
    } catch (error) {
      await route.fulfill({
        status: 400,
        json: {
          message: String(error).includes("after configuration changed")
            ? "after configuration changed"
            : "controlled failure",
          code: "P0001",
        },
      });
    }
  });
  return calls;
}
async function admin(page: Page, reverseGuests = false) {
  await backend(page, f.admin, false, reverseGuests);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill("fixture@example.test");
  await page.getByLabel("Senha", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/painel$/);
}

async function guest(page: Page, member = "a") {
  const uid = member === "a" ? f.owner : f.secondDevice,
    name = member === "a" ? f.a.name : f.b.name;
  if (member === "b")
    db.sql(
      `update invitation_sessions set profile_guest_id='${f.b.id}' where user_id='${uid}';`,
    );
  const calls = await backend(page, uid);
  await page.goto("/");
  await page.getByLabel("Nome do convidado", { exact: true }).fill(name);
  await page.getByLabel("Senha do convite", { exact: true }).fill("1234");
  await page
    .getByRole("button", { name: "Abrir convite", exact: true })
    .click();
  await expect(page).toHaveURL(/\/inicio$/);
  return calls;
}
for (const width of [320, 390, 768, 1280])
  test(`ADMIN navigation, shared location preview and settings at ${width}px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await admin(page);
    await expect(
      page.getByRole("link", { name: "Airbnb", exact: true }),
    ).toBeVisible();
    const nav = await page.locator('[data-theme-nav="true"]').allTextContents();
    expect(nav.indexOf("Airbnb")).toBe(nav.indexOf("Local") + 1);
    expect(nav.indexOf("Minha conta")).toBe(nav.indexOf("Airbnb") + 1);
    await page.getByRole("link", { name: "Airbnb", exact: true }).click();
    await expect(page).toHaveURL(/\/after$/);
    await page.screenshot({
      path: `/tmp/after-screen-${width}.png`,
      animations: "disabled",
    });
    await page
      .getByRole("button", { name: "Configurar espaço", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Configurar espaço",
      exact: true,
    });
    await expect(
      dialog.getByLabel("Nome da tela", { exact: true }),
    ).toHaveValue("Airbnb");
    await dialog
      .getByLabel("Pesquisar convidados", { exact: true })
      .fill("pessoa qr familiar");
    await expect(dialog.getByRole("checkbox")).toHaveCount(1);
    await dialog.getByLabel("Pesquisar convidados", { exact: true }).fill("");
    const other = dialog.getByRole("checkbox", { name: new RegExp(f.b.name) });
    await other.click();
    await expect(dialog).toContainText("2 convidado(s) selecionado(s)");
    await other.click();
    await expect(dialog).toContainText("1 convidado(s) selecionado(s)");
    await dialog
      .getByLabel("Nome da tela", { exact: true })
      .scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `/tmp/after-editor-${width}.png`,
      animations: "disabled",
    });
    await dialog
      .getByRole("radio", { name: "Programar data e horário", exact: true })
      .click();
    await expect(
      dialog.getByRole("textbox", { name: "Data", exact: true }),
    ).toBeVisible();
    const bounds = await dialog.boundingBox();
    for (const radio of await dialog.getByRole("radio").all()) {
      const box = await radio.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(
        bounds!.x + bounds!.width,
      );
    }
    await page.screenshot({
      path: `/tmp/after-release-${width}.png`,
      animations: "disabled",
    });
    await dialog
      .getByRole("radio", {
        name: "Disponibilizar imediatamente",
        exact: true,
      })
      .click();
    await dialog
      .getByRole("button", { name: "Pré-visualizar tela", exact: true })
      .click();
    const preview = page.getByRole("dialog", { name: "Airbnb", exact: true });
    await expect(preview).toContainText("Segundo parágrafo.");
    await expect(
      preview.getByRole("button", { name: "Abrir localização", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `/tmp/after-admin-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    const renamed = width === 320 ? "W".repeat(32) : "After";
    await dialog.getByLabel("Nome da tela", { exact: true }).fill(renamed);
    await dialog
      .getByRole("button", { name: "Salvar configuração", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: renamed, exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
test("guest uses same modal/GPS/address, records once, no persistent content, revocation redirects", async ({
  page,
  context,
}) => {
  const calls = await guest(page);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toBeVisible();
  const nav = await page.locator('[data-theme-nav="true"]').allTextContents();
  expect(nav.indexOf("Airbnb")).toBe(nav.indexOf("Local") + 1);
  await page.evaluate(() => {
    (window as any).__afterOpened = [];
    window.open = (url?: string | URL) =>
      (window as any).__afterOpened.push(String(url)) && null;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as any).__afterCopied = text;
        },
      },
    });
  });
  await page.getByRole("link", { name: "Airbnb", exact: true }).click();
  await expect(page).toHaveURL(/\/after$/);
  await expect(
    page.getByText("Rua restrita de teste 123", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Abrir localização", exact: true })
    .click();
  const chooser = page.getByRole("dialog", {
    name: "Abrir localização",
    exact: true,
  });
  await chooser
    .getByRole("button", { name: "Google Maps", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__afterOpened))
    .toContain("https://maps.google.com/custom-after");
  await page.keyboard.press("Escape");
  await expect(chooser).toHaveCount(0);
  await page
    .getByRole("button", { name: "Abrir link de GPS", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Copiar endereço", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__afterCopied))
    .toBe("Rua restrita de teste 123");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "Rua restrita",
  );
  await page.clock.install();
  await page.clock.fastForward(31000);
  expect(
    calls.filter(
      (c) => c.fn === "record_guest_activity" && c.args.p_kind === "AFTER",
    ),
  ).toHaveLength(1);
  await context.setOffline(true);
  await expect(page).toHaveURL(/\/inicio$/);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toHaveCount(0);
  await context.setOffline(false);
  await page.clock.fastForward(31000);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Airbnb", exact: true }).click();
  await expect(page).toHaveURL(/\/after$/);
  save({ ...values(), guest_ids: [] });
  await page.clock.fastForward(31000);
  await expect(page).toHaveURL(/\/inicio$/);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Rua restrita de teste 123", { exact: true }),
  ).toHaveCount(0);
});
test("same-family unselected guest cannot enter or receive content", async ({
  page,
}) => {
  await guest(page, "b");
  await page.goto("/after");
  await expect(page).toHaveURL(/\/inicio$/);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toHaveCount(0);
  expect(db.rpc(f.secondDevice, "after_snapshot", { p_event: f.event })).toBe(
    null,
  );
});
test("CEREMONIALIST cannot enter or receive content", async ({ page }) => {
  await backend(page, f.staff);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill("fixture@example.test");
  await page.getByLabel("Senha", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/inicio$/);
  await page.goto("/after");
  await expect(page).toHaveURL(/\/inicio$/);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toHaveCount(0);
});
test("advancing client clock cannot grant access; server release appears without new login", async ({
  page,
}) => {
  const future = db.sql("select clock_timestamp()+interval '1 hour'").trim();
  save({ ...values(), release_at: future });
  await guest(page);
  await page.clock.install();
  await page.clock.fastForward(2 * 3600000);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toHaveCount(0);
  await page.goto("/after");
  await expect(page).toHaveURL(/\/inicio$/);
  db.sql(
    "update after_private.settings set release_at=clock_timestamp()-interval '1 second';",
  );
  await page.clock.fastForward(31000);
  await expect(
    page.getByRole("link", { name: "Airbnb", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Airbnb", exact: true }).click();
  await expect(
    page.getByText("Rua restrita de teste 123", { exact: true }),
  ).toBeVisible();
});

test("open editor preserves its expected version across revalidation and cannot restore revoked grants", async ({
  page,
}) => {
  await admin(page);
  await page.getByRole("link", { name: "Airbnb", exact: true }).click();
  await page
    .getByRole("button", { name: "Configurar espaço", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Configurar espaço",
    exact: true,
  });
  await dialog
    .getByLabel("Mensagem de apresentação", { exact: true })
    .fill("Rascunho não salvo");
  save({ ...values(), name: "Nome remoto", guest_ids: [] });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page
      .locator('[data-theme-nav="true"]')
      .filter({ hasText: "Nome remoto" })
      .first(),
  ).toHaveCount(1);
  await dialog
    .getByRole("button", { name: "Salvar configuração", exact: true })
    .click();
  await expect(dialog).toContainText(
    "A configuração mudou. Atualize antes de salvar.",
  );
  await expect(
    dialog.getByLabel("Mensagem de apresentação", { exact: true }),
  ).toHaveValue("Rascunho não salvo");
  expect(current().name).toBe("Nome remoto");
  expect(current().management.guest_ids).toEqual([]);
  expect(current().message).toBe(values().message);
});

for (const width of [320, 1280])
  test(`independent venue name persists for ADMIN and guest without changing links at ${width}px`, async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const original = current();
    const venue = "AnaLu — Nome editado";
    await admin(page);
    await page.getByRole("link", { name: "Airbnb", exact: true }).click();
    await expect(
      page.getByText("AnaLu Eventos e Decorações", { exact: true }),
    ).toBeVisible();
    const originalMap = await page
      .locator('iframe[title="Mapa — Airbnb"]')
      .getAttribute("src");
    await page
      .getByRole("button", { name: "Configurar espaço", exact: true })
      .click();
    const editor = page.getByRole("dialog", {
      name: "Configurar espaço",
      exact: true,
    });
    await expect(
      editor.getByLabel("Nome da tela", { exact: true }),
    ).toHaveValue("Airbnb");
    await expect(
      editor.getByLabel("Nome do espaço/local", { exact: true }),
    ).toHaveValue("AnaLu Eventos e Decorações");
    await editor
      .getByLabel("Nome do espaço/local", { exact: true })
      .fill(venue);
    await editor
      .getByRole("button", { name: "Pré-visualizar tela", exact: true })
      .click();
    const preview = page.getByRole("dialog", { name: "Airbnb", exact: true });
    await expect(preview.getByText(venue, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await editor
      .getByRole("button", { name: "Salvar configuração", exact: true })
      .click();
    await expect(editor).toHaveCount(0);
    expect(current()).toEqual({
      ...original,
      venue_name: venue,
      version: original.version + 1,
    });
    await page.reload();
    await expect(page.getByText(venue, { exact: true })).toBeVisible();
    await expect(page.locator('iframe[title="Mapa — Airbnb"]')).toHaveAttribute(
      "src",
      originalMap!,
    );
    await expect(
      page.getByRole("link", { name: "Airbnb", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Configurar espaço", exact: true })
      .click();
    await expect(
      editor.getByLabel("Nome do espaço/local", { exact: true }),
    ).toHaveValue(venue);
    await page.screenshot({
      path: `/tmp/after-venue-editor-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
    });
    try {
      const guestPage = await context.newPage();
      await guest(guestPage);
      await guestPage
        .getByRole("link", { name: "Airbnb", exact: true })
        .click();
      await expect(guestPage.getByText(venue, { exact: true })).toBeVisible();
      await guestPage.evaluate(() => {
        (window as any).__afterOpened = [];
        window.open = (url?: string | URL) => (
          (window as any).__afterOpened.push(String(url)),
          null
        );
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              (window as any).__afterCopied = text;
            },
          },
        });
      });
      await guestPage
        .getByRole("button", { name: "Abrir localização", exact: true })
        .click();
      await guestPage
        .getByRole("dialog", { name: "Abrir localização", exact: true })
        .getByRole("button", { name: "Google Maps", exact: true })
        .click();
      await expect
        .poll(() => guestPage.evaluate(() => (window as any).__afterOpened))
        .toContain(original.location_url);
      await guestPage.keyboard.press("Escape");
      await guestPage
        .getByRole("button", { name: "Abrir link de GPS", exact: true })
        .click();
      await expect
        .poll(() => guestPage.evaluate(() => (window as any).__afterOpened))
        .toContain(original.gps_url);
      await guestPage
        .getByRole("button", { name: "Copiar endereço", exact: true })
        .click();
      await expect
        .poll(() => guestPage.evaluate(() => (window as any).__afterCopied))
        .toBe(original.address);
      expect(
        await guestPage.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await guestPage.screenshot({
        path: `/tmp/after-venue-guest-${width}.png`,
        animations: "disabled",
      });
    } finally {
      await context.close();
    }
  });

test("After guest search stays alphabetical with reversed backend order and preserves selection", async ({
  page,
}) => {
  await admin(page, true);
  await page.getByRole("link", { name: "Airbnb", exact: true }).click();
  await page
    .getByRole("button", { name: "Configurar espaço", exact: true })
    .click();
  const editor = page.getByRole("dialog", {
    name: "Configurar espaço",
    exact: true,
  });
  const labels = () =>
    editor
      .getByRole("checkbox")
      .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")!));
  const names = await labels();
  expect(names.length).toBeGreaterThan(1);
  expect(names).toEqual(
    [...names].sort((a, b) =>
      a.localeCompare(b, "pt-BR", { sensitivity: "base" }),
    ),
  );
  await editor
    .getByLabel("Pesquisar convidados", { exact: true })
    .fill("pessoa");
  const filtered = await labels();
  expect(filtered).toEqual(
    [...filtered].sort((a, b) =>
      a.localeCompare(b, "pt-BR", { sensitivity: "base" }),
    ),
  );
  await expect(
    editor.getByRole("checkbox", { name: new RegExp(f.a.name) }),
  ).toBeChecked();
  await page.keyboard.press("Escape");
  expect(current().management.guest_ids).toEqual([f.a.id]);
});

for (const width of [320, 1280])
  test(`ADMIN Airbnb tag, combined Excel filters and private print/PDF at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    save({
      ...values(),
      name: "Outro nome",
      release_at: "2099-01-01T00:00:00Z",
    });
    const before = current();
    await admin(page);
    await page.getByRole("link", { name: "Convidados", exact: true }).click();
    const row = page.locator(`[data-guest-row="${f.a.id}"]`);
    await expect(row.locator('[data-system-tag="airbnb"]')).toHaveText(
      "Airbnb",
    );
    await expect(
      page.locator(`[data-guest-row="${f.b.id}"] [data-system-tag="airbnb"]`),
    ).toHaveCount(0);
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `/tmp/airbnb-tags-${width}.png`,
      animations: "disabled",
    });
    await page.emulateMedia({ media: "print", reducedMotion: "reduce" });
    await expect(row.locator('[data-system-tag="airbnb"]')).toHaveCSS(
      "display",
      "none",
    );
    await expect(
      row.getByRole("button", {
        name: `Abrir ficha de ${f.a.name}`,
        exact: true,
      }),
    ).toBeVisible();
    await page.emulateMedia({ media: "screen", reducedMotion: "reduce" });
    await page
      .getByLabel("Filtrar convidados", { exact: true })
      .selectOption("AIRBNB");
    await expect(page.locator("[data-guest-row]")).toHaveCount(1);
    await page
      .getByLabel("Buscar pessoa ou família", { exact: true })
      .fill(f.a.name);
    await expect(page.locator("[data-guest-row]")).toHaveCount(1);
    await page
      .getByRole("button", { name: "Baixar lista de convidados", exact: true })
      .click();
    const choices = page.getByRole("dialog", {
      name: "Filtrar lista de convidados",
      exact: true,
    });
    await expect(
      choices.getByRole("checkbox", { name: "Airbnb", exact: true }),
    ).toBeChecked();
    await choices
      .getByRole("checkbox", { name: "Confirmados", exact: true })
      .click();
    await choices
      .getByRole("button", { name: "Continuar", exact: true })
      .click();
    const formats = page.getByRole("dialog", {
      name: "Baixar lista de convidados",
      exact: true,
    });
    const excelPromise = page.waitForEvent("download");
    await formats
      .getByRole("button", { name: "Excel (.xlsx)", exact: true })
      .click();
    const sheet = await readSheet(
      (await (await excelPromise).path())!,
      "Convidados",
    );
    expect(sheet).toHaveLength(6);
    expect(sheet[5][1]).toBe(f.a.name);
    expect(sheet[5][3]).toContain("Airbnb");
    // PDF retains the original eligibility and does not carry the screen's private filter.
    await page
      .getByRole("button", { name: "Baixar lista de convidados", exact: true })
      .click();
    await choices
      .getByRole("button", { name: "Continuar", exact: true })
      .click();
    const pdfPromise = page.waitForEvent("download");
    await formats
      .getByRole("button", { name: "PDF (.pdf)", exact: true })
      .click();
    const file = await pdfPromise;
    const fs = await import("node:fs/promises");
    const pages = await readPdf(
      new Uint8Array(await fs.readFile((await file.path())!)),
    );
    const text = pages.map((p) => p.text).join(" ");
    expect(text).not.toContain("Airbnb");
    expect(text).toContain(f.a.name);
    expect(text).toContain(f.b.name);
    expect(current()).toEqual(before);
  });

test("ADMIN selection changes update derived tags without creating a separate classification", async ({
  page,
}) => {
  await admin(page);
  await page.getByRole("link", { name: "Convidados", exact: true }).click();
  await expect(page.locator('[data-system-tag="airbnb"]')).toHaveCount(1);
  await page.getByRole("link", { name: "Airbnb", exact: true }).click();
  await page
    .getByRole("button", { name: "Configurar espaço", exact: true })
    .click();
  const editor = page.getByRole("dialog", {
    name: "Configurar espaço",
    exact: true,
  });
  await editor.getByRole("checkbox", { name: new RegExp(f.a.name) }).click();
  await editor.getByRole("checkbox", { name: new RegExp(f.b.name) }).click();
  await editor
    .getByRole("button", { name: "Salvar configuração", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("link", { name: "Convidados", exact: true }).click();
  await expect(
    page.locator(`[data-guest-row="${f.a.id}"] [data-system-tag="airbnb"]`),
  ).toHaveCount(0);
  await expect(
    page
      .locator(`[data-guest-row="${f.b.id}"] [data-system-tag="airbnb"]`)
      .filter({ visible: true }),
  ).toHaveCount(1);
  await page.reload();
  await expect(
    page
      .locator(`[data-guest-row="${f.b.id}"] [data-system-tag="airbnb"]`)
      .filter({ visible: true }),
  ).toHaveCount(1);
  await page
    .getByLabel("Filtrar convidados", { exact: true })
    .selectOption("AIRBNB");
  await expect(page.locator("[data-guest-row]")).toHaveCount(1);
  expect(current().management.guest_ids).toEqual([f.b.id]);
});

test("Airbnb lookup failure blocks incomplete Excel without blocking existing PDF", async ({
  page,
}) => {
  await backend(page, f.admin, "after");
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill("fixture@example.test");
  await page.getByLabel("Senha", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/painel$/);
  await page.getByRole("link", { name: "Convidados", exact: true }).click();
  await page
    .getByRole("button", { name: "Baixar lista de convidados", exact: true })
    .click();
  const choices = page.getByRole("dialog", {
    name: "Filtrar lista de convidados",
    exact: true,
  });
  await expect(choices).toContainText("Aguarde a seleção do Airbnb");
  await choices.getByRole("checkbox", { name: "Todos", exact: true }).click();
  await choices.getByRole("button", { name: "Continuar", exact: true }).click();
  const formats = page.getByRole("dialog", {
    name: "Baixar lista de convidados",
    exact: true,
  });
  await expect(
    formats.getByRole("button", { name: "Excel (.xlsx)", exact: true }),
  ).toBeDisabled();
  await expect(
    formats.getByRole("button", { name: "PDF (.pdf)", exact: true }),
  ).toBeEnabled();
});

test("Guests and CEREMONIALIST do not receive the Airbnb selection or export option", async ({
  page,
}) => {
  const guestContent = db.rpc(f.owner, "after_snapshot", { p_event: f.event });
  expect(guestContent.management).toBeUndefined();
  expect(db.rpc(f.staff, "after_snapshot", { p_event: f.event })).toBeNull();
  await backend(page, f.staff);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill("fixture@example.test");
  await page.getByLabel("Senha", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.goto("/dia-do-evento");
  const trigger = page.getByRole("button", {
    name: "Baixar lista de convidados",
    exact: true,
  });
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("checkbox", { name: "Airbnb", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("dialog").getByRole("checkbox")).toHaveCount(12);
  await expect(page.locator('[data-system-tag="airbnb"]')).toHaveCount(0);
});

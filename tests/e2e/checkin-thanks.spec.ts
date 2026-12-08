import { test, expect, type Page } from "@playwright/test";
import { TestPostgres } from "../support/postgres";
import { ticketFixture } from "../support/ticket-fixture";
import { thanksRpc } from "../../scripts/test-checkin-thanks";
import { thanksTemplate } from "../../supabase/functions/_shared/checkin-thanks-content";
const db = new TestPostgres();
let f: ReturnType<typeof ticketFixture>;
test.beforeAll(async () => {
  test.setTimeout(120000);
  await db.start();
  f = ticketFixture(db);
});
test.afterAll(() => db.stop());
async function backend(page: Page, uid: string) {
  const user = {
    id: uid,
    aud: "authenticated",
    role: "authenticated",
    is_anonymous: false,
    email: "fixture@example.test",
  };
  const enc = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const session = {
    access_token: `${enc({ alg: "HS256" })}.${enc({ sub: uid, exp: Math.floor(Date.now() / 1000) + 3600, role: "authenticated" })}.fixture`,
    refresh_token: "fixture-refresh",
    token_type: "bearer",
    expires_in: 3600,
    user,
  };
  const calls: any[] = [];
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
        data =
          fn === "checkin_thanks_admin"
            ? thanksRpc(
                db,
                uid,
                fn,
                args.p_event,
                args.p_action,
                args.p_payload,
              )
            : db.rpc(uid, fn, args);
      } else if (path === "/functions/v1/dispatch-notifications") {
        calls.push({ fn: "dispatch", args });
        if (args.checkin_thanks === "STATUS") data = { provider_ready: true };
        else if (args.checkin_thanks === "PREVIEW") {
          const cfg = thanksRpc(db, uid, "checkin_thanks_admin", f.event);
          data = thanksTemplate(
            cfg.subject,
            cfg.body,
            args.name || "Convidado de teste",
            cfg.image_url,
          );
        } else if (args.checkin_thanks === "TEST")
          data = { status: "accepted" }; // provider boundary is mocked: never a real email
        else data = { status: "accepted" };
      }
      await route.fulfill({ json: data });
    } catch {
      await route.fulfill({
        status: 400,
        json: { message: "controlled failure", code: "P0001" },
      });
    }
  });
  return calls;
}
async function login(page: Page, uid: string) {
  const calls = await backend(page, uid);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill("fixture@example.test");
  await page.getByLabel("Senha", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(uid === f.staff ? /\/inicio$/ : /\/painel$/);
  return calls;
}
for (const width of [320, 1280])
  test(`thanks admin saves, reloads and previews approved mail at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const calls = await login(page, f.admin);
    await page.getByRole("link", { name: "Notificações", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Salvar agradecimento", exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByLabel("Assunto do agradecimento", { exact: true }),
    ).toHaveValue("Que alegria ter você aqui com a gente! 💙💍");
    const state = thanksRpc(db, f.admin, "checkin_thanks_admin", f.event);
    expect(state.enabled).toBe(false);
    await page
      .getByRole("button", {
        name: "Pré-visualizar agradecimento",
        exact: true,
      })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Pré-visualização do agradecimento",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    const frame = page.frameLocator(
      'iframe[title="E-mail de agradecimento pela presença"]',
    );
    await expect(
      frame.getByText("O grande dia chegou e você está aqui!", { exact: true }),
    ).toBeVisible();
    await expect(frame.locator("img")).toHaveCount(0);
    await expect(frame.locator("em")).toContainText("15 de dezembro de 2026");
    expect(
      await frame
        .locator("body")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: `/tmp/thanks-preview-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page
      .getByLabel("Imagem de cabeçalho do agradecimento (opcional)", {
        exact: true,
      })
      .fill("");
    await page
      .getByRole("button", { name: "Salvar agradecimento", exact: true })
      .click();
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Salvar agradecimento", exact: true }),
    ).toBeEnabled();
    expect(
      thanksRpc(db, f.admin, "checkin_thanks_admin", f.event).enabled,
    ).toBe(false);
    expect(calls.some((c) => c.args.checkin_thanks === "TEST")).toBe(false);
    await page
      .getByText("Agradecimento pela presença", { exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `/tmp/thanks-admin-${width}.png`,
      animations: "disabled",
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
test("controlled test uses separate mocked provider while automatic remains disabled", async ({
  page,
}) => {
  const calls = await login(page, f.admin);
  await page.getByRole("link", { name: "Notificações", exact: true }).click();
  await page
    .getByLabel("E-mail para teste do agradecimento", { exact: true })
    .fill("controlled@example.test");
  await page
    .getByRole("button", { name: "Enviar teste de agradecimento", exact: true })
    .click();
  await expect
    .poll(() => calls.filter((c) => c.args.checkin_thanks === "TEST").length)
    .toBe(1);
  expect(
    thanksRpc(db, f.admin, "checkin_thanks_admin", f.event).results,
  ).toEqual([]);
  expect(db.sql("select count(*) from checkins;").trim()).toBe("0");
});
test("CEREMONIALIST has neither section nor email management permission", async ({
  page,
}) => {
  await login(page, f.staff);
  await expect(
    page.getByRole("link", { name: "Notificações", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Agradecimento pela presença", { exact: true }),
  ).toHaveCount(0);
  expect(() =>
    thanksRpc(db, f.staff, "checkin_thanks_admin", f.event),
  ).toThrow();
});

for (const width of [320, 1280])
  test(`ADMIN deletes guest with ${width === 320 ? "pending" : "accepted"} thanks and preserves history at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const name = `Exclusão agradecimento ${width}`;
    const guest = f.action("GUEST_CREATE", {
      name,
      email: "deletion@example.test",
    });
    db.sql(
      `update notification_private.thanks_settings set enabled=true;update rsvps set status='CONFIRMED' where guest_id='${guest.id}';`,
    );
    const { randomUUID } = await import("node:crypto");
    db.rpc(f.staff, "app_mutate", {
      p_event: f.event,
      p_type: "CHECKIN_CREATE",
      p_mutation: randomUUID(),
      p_payload: { guest_id: guest.id, method: "MANUAL" },
    });
    const job = db
      .sql(
        `select id from notification_jobs where guest_id='${guest.id}' and checkin_thanks;`,
      )
      .trim();
    if (width === 1280)
      db.sql(
        `update notification_jobs set status='sent',attempts=1 where id='${job}';update notification_private.thanks_context set accepted_at=now() where job_id='${job}';insert into delivery_attempts(event_id,job_id,status,provider,provider_id) values('${f.event}','${job}','sent','resend','browser-mocked-provider');`,
      );
    const calls = await login(page, f.admin);
    await page.getByRole("link", { name: "Convidados", exact: true }).click();
    await page
      .getByRole("button", { name: `Excluir convidado ${name}`, exact: true })
      .click();
    const confirmation = page.getByRole("dialog").last();
    await confirmation
      .getByRole("button", { name: "Excluir", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: `Abrir ficha de ${name}`, exact: true }),
    ).toHaveCount(0);
    expect(
      db.sql(`select count(*) from guests where id='${guest.id}';`).trim(),
    ).toBe("0");
    expect(
      db
        .sql(`select count(*) from checkins where guest_id='${guest.id}';`)
        .trim(),
    ).toBe("0");
    expect(
      db.sql(`select status from notification_jobs where id='${job}';`).trim(),
    ).toBe(width === 320 ? "skipped" : "sent");
    if (width === 1280)
      expect(
        db
          .sql(
            `select provider_id from delivery_attempts where job_id='${job}';`,
          )
          .trim(),
      ).toBe("browser-mocked-provider");
    await page.reload();
    await expect(
      page.getByRole("button", { name: `Abrir ficha de ${name}`, exact: true }),
    ).toHaveCount(0);
    expect(
      calls.some(
        (c) => c.fn === "dispatch" && c.args.checkin_thanks === "TEST",
      ),
    ).toBe(false);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });

test("guest deletion reports a safe known cause and logs only action/code", async ({
  page,
}) => {
  const guest = f.action("GUEST_CREATE", {
    name: "Erro de exclusão controlado",
  });
  const warnings: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "warning") warnings.push(m.text());
  });
  await login(page, f.admin);
  await page.route("**/rest/v1/rpc/admin_action", (route) => {
    if (route.request().postDataJSON()?.p_action === "GUEST_DELETE")
      return route.fulfill({
        status: 409,
        json: {
          code: "23503",
          message: "thanks_context_event_id_guest_id_fkey",
          details: "private@example.test",
        },
      });
    return route.fallback();
  });
  await page.getByRole("link", { name: "Convidados", exact: true }).click();
  await page
    .getByRole("button", {
      name: "Excluir convidado Erro de exclusão controlado",
      exact: true,
    })
    .click();
  await page
    .getByRole("dialog")
    .last()
    .getByRole("button", { name: "Excluir", exact: true })
    .click();
  await expect(
    page.getByText(/Não foi possível excluir porque ainda há vínculos/).first(),
  ).toBeVisible();
  await expect(
    page.getByText(/thanks_context|private@example.test/),
  ).toHaveCount(0);
  expect(
    warnings.some(
      (w) => w.includes("guest_deletion_failed") && w.includes("23503"),
    ),
  ).toBe(true);
  expect(warnings.join(" ")).not.toMatch(/thanks_context|private@example.test/);
  expect(
    db.sql(`select count(*) from guests where id='${guest.id}';`).trim(),
  ).toBe("1");
});

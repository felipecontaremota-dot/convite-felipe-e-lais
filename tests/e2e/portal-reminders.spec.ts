import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { TestPostgres } from "../support/postgres";
import { ticketFixture } from "../support/ticket-fixture";
const db = new TestPostgres();
let f: ReturnType<typeof ticketFixture>;
let old: string, recent: string;
const pending = (uid = f.owner, guest = f.a.id) =>
  db.rpc(uid, "portal_reminders", { p_event: f.event, p_guest: guest });
const publish = (
  title: string,
  body = "Mensagem original **importante** 💙\n\nSegundo parágrafo.",
) => {
  const id = randomUUID();
  f.action("NOTIFICATION_PUBLISH", {
    id,
    title,
    body,
    channels: ["EMAIL", "PUSH"],
    audience: "GENERAL",
  });
  return id;
};
test.beforeAll(async () => {
  test.setTimeout(120000);
  await db.start();
  f = ticketFixture(db);
  db.sql(
    `update events set starts_at=clock_timestamp()+interval '31 days' where id='${f.event}'`,
  );
});
test.beforeEach(() => {
  db.sql(
    "update messages set deleted_at=clock_timestamp() where notification_origin is not null;delete from notification_private.modal_receipts;delete from notification_private.modal_settings;",
  );
  db.sql(
    `update invitation_sessions set profile_guest_id='${f.a.id}' where user_id='${f.secondDevice}';`,
  );
  old = publish("Lembrete histórico antigo");
  recent = publish("Lembrete histórico recente");
  db.sql(
    `update messages set published_at=clock_timestamp()-interval '2 days' where id='${old}';update messages set published_at=clock_timestamp()-interval '1 day' where id='${recent}';`,
  );
});
test.afterAll(() => db.stop());
async function backend(
  page: Page,
  uid: string,
  fail: boolean | "malformed" = false,
) {
  const enc = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const user = {
    id: uid,
    aud: "authenticated",
    role: "authenticated",
    is_anonymous: uid !== f.admin && uid !== f.staff,
    email: "fixture@example.test",
  };
  const session = {
    access_token: `${enc({ alg: "HS256" })}.${enc({ sub: uid, exp: Math.floor(Date.now() / 1000) + 365 * 86400, role: "authenticated" })}.fixture`,
    refresh_token: "fixture-refresh",
    token_type: "bearer",
    expires_in: 365 * 86400,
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
        if (fail === true && fn === "guest_activity_history")
          throw Error("controlled outage");
        data =
          fail === "malformed" && fn === "guest_activity_history"
            ? {}
            : db.rpc(uid, fn, args);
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
async function admin(page: Page) {
  await backend(page, f.admin);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill("fixture@example.test");
  await page.getByLabel("Senha", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/painel$/);
}

async function guest(page: Page, member = "a", deviceUid?: string) {
  const uid = deviceUid || (member === "a" ? f.owner : f.secondDevice),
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
const dialog = (page: Page, title = "Lembrete histórico antigo") =>
  page.getByRole("dialog", { name: title, exact: true });
test("historical queue, explicit close, independent receipts, new session and cache reset", async ({
  page,
  browser,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await guest(page);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText("1 de 2 lembretes");
  await expect(dialog(page).getByText("importante", { exact: true })).toHaveCSS(
    "font-weight",
    "700",
  );
  expect(pending().total).toBe(2);
  await page.mouse.click(2, 2);
  await expect(dialog(page)).toBeVisible();
  await dialog(page)
    .getByRole("button", { name: "Fechar lembrete", exact: true })
    .click();
  await expect(dialog(page, "Lembrete histórico recente")).toBeVisible();
  await expect(dialog(page, "Lembrete histórico recente")).toContainText(
    "2 de 2 lembretes",
  );
  await dialog(page, "Lembrete histórico recente")
    .getByRole("button", { name: "Fechar modal", exact: true })
    .click();
  await expect.poll(() => pending().total).toBe(0);
  await page.reload();
  await expect(page).toHaveURL(/\/inicio$/);
  await expect(dialog(page)).toHaveCount(0);
  await page.evaluate(() => localStorage.clear());
  await guest(page);
  await expect(dialog(page)).toHaveCount(0);
  const other = await browser.newContext({ baseURL: "http://127.0.0.1:8083" });
  const otherPage = await other.newPage();
  await guest(otherPage, "a", f.secondDevice);
  await expect(dialog(otherPage)).toHaveCount(0);
  await other.close();
  const member = await browser.newContext({ baseURL: "http://127.0.0.1:8083" });
  const memberPage = await member.newPage();
  await guest(memberPage, "b");
  await expect(dialog(memberPage)).toBeVisible();
  expect(pending(f.secondDevice, f.b.id).total).toBe(2);
  await member.close();
  expect(
    db
      .sql(
        "select count(*) from audit_logs where entity='guest_activity' and action='REMINDER_DISMISSED'",
      )
      .trim(),
  ).toBe("2");
});
test("video priority: fetching is not presentation; unfinished dismissal reappears after reload", async ({
  page,
}) => {
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      const el = document.createElement("div");
      el.className = "proposal-space";
      el.dataset.phase = "open";
      el.id = "fixture-video";
      document.body.appendChild(el);
    }),
  );
  await guest(page);
  await expect.poll(() => pending().total).toBe(2);
  await expect(dialog(page)).toHaveCount(0);
  expect(
    db.sql("select count(*) from notification_private.modal_receipts").trim(),
  ).toBe("0");
  await page.evaluate(() => document.querySelector("#fixture-video")?.remove());
  await expect(dialog(page)).toBeVisible();
  await expect
    .poll(() =>
      db
        .sql(
          "select count(*) from notification_private.modal_receipts where presented_at is not null",
        )
        .trim(),
    )
    .toBe("1");
  await page.reload();
  await page.evaluate(() => document.querySelector("#fixture-video")?.remove());
  await expect(dialog(page)).toBeVisible();
  expect(pending().total).toBe(2);
});
test("future reminder cannot be unlocked by client clock; existing session receives real publication", async ({
  page,
}) => {
  db.sql(
    `update messages set published_at=clock_timestamp()+interval '1 day' where id in ('${old}','${recent}')`,
  );
  const calls = await guest(page);
  await expect
    .poll(() => calls.filter((c) => c.fn === "portal_reminders").length)
    .toBeGreaterThan(0);
  await expect(dialog(page)).toHaveCount(0);
  await page.clock.install();
  await page.clock.fastForward(2 * 86400000);
  await expect(dialog(page)).toHaveCount(0);
  db.sql(
    `update messages set published_at=clock_timestamp()-interval '1 second' where id='${old}'`,
  );
  await page.clock.fastForward(31000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(dialog(page)).toBeVisible();
});
for (const width of [320, 390, 768, 1280])
  test(`long original content, image proportions and sticky close ${width}px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    const content =
      "Olá 💙\n\n**Informação importante**\n\n![Monograma oficial](https://images.example.test/monogram.png)\n\n" +
      "Texto original do lembrete.\n\n".repeat(35) +
      "https://example.test/info";
    db.sql(
      `update messages set content='${content.replaceAll("'", "''")}' where id='${old}'`,
    );
    await page.route("https://images.example.test/monogram.png", (route) =>
      route.fulfill({
        path: "assets/branding/Monograma Dourado F & L.png",
        contentType: "image/png",
      }),
    );
    await guest(page);
    await expect(dialog(page)).toBeVisible();
    const image = dialog(page).getByRole("img", { name: "Monograma oficial" });
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
    const ratio = await image.evaluate((el: HTMLImageElement) => ({
      natural: el.naturalWidth / el.naturalHeight,
      display:
        el.getBoundingClientRect().width / el.getBoundingClientRect().height,
    }));
    expect(ratio.display).toBeCloseTo(ratio.natural, 2);
    const close = dialog(page).getByRole("button", {
      name: "Fechar lembrete",
      exact: true,
    });
    await expect(close).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `/tmp/portal-reminder-${width}.png`,
      animations: "disabled",
    });
    await close.click();
    await expect(dialog(page, "Lembrete histórico recente")).toBeVisible();
  });
test("ADMIN can independently disable portal presentation without changing publication or channels", async ({
  page,
}) => {
  await admin(page);
  await page.getByRole("link", { name: "Notificações", exact: true }).click();
  const toggle = page.getByRole("checkbox", {
    name: "Exibir lembrete no convite digital",
    exact: true,
  });
  await expect(toggle.first()).toBeVisible();
  const card = page
    .locator("div")
    .filter({
      has: page.getByRole("button", {
        name: "Excluir notificação: Lembrete histórico antigo",
        exact: true,
      }),
    })
    .filter({ has: toggle })
    .last();
  await expect(
    card.getByRole("checkbox", {
      name: "Exibir lembrete no convite digital",
      exact: true,
    }),
  ).toHaveAttribute("aria-checked", "true");
  await card
    .getByRole("checkbox", {
      name: "Exibir lembrete no convite digital",
      exact: true,
    })
    .click();
  await expect
    .poll(() => pending().items.map((m: any) => m.id))
    .toEqual([recent]);
  expect(
    db
      .sql(
        `select deleted_at is null and published_at is not null from messages where id='${old}'`,
      )
      .trim(),
  ).toBe("t");
});
test("individual invitation link uses the same pending queue and backend dismissal", async ({
  page,
}) => {
  const snapshot = db.rpc(f.admin, "app_snapshot", { p_event: f.event });
  const unit = snapshot.invitations.find(
    (i: any) => i.id === f.individual.invitation_id,
  );
  expect(unit.sharing_code).toBeTruthy();
  db.sql(`delete from invitation_sessions where user_id='${f.stranger}'`);
  await backend(page, f.stranger);
  await page.route("**/functions/v1/redeem-invitation", async (route) => {
    const args = route.request().postDataJSON();
    const q = (v: unknown) =>
      v == null ? "null" : `'${String(v).replaceAll("'", "''")}'`;
    try {
      const data = JSON.parse(
        db
          .sql(
            `begin;set local role service_role;select ${args.action === "identify" ? `identify_invitation('${f.event}','${f.stranger}',${q(args.code)},'link-fixture')` : `redeem_invitation_tracked('${f.event}','${f.stranger}',${q(args.code)},null,${q(args.pin)},'link-fixture','iPhone',null)`};commit;`,
          )
          .trim(),
      );
      await route.fulfill({ json: data });
    } catch {
      await route.fulfill({
        status: 400,
        json: { code: "invalid_invitation" },
      });
    }
  });
  await page.goto(`/c/${unit.sharing_code}`);
  await page.getByLabel("Senha de acesso", { exact: true }).fill(unit.pin);
  await page
    .getByRole("button", { name: "Abrir convite", exact: true })
    .click();
  await expect(page).toHaveURL(/\/inicio$/);
  await expect(dialog(page)).toBeVisible();
  await dialog(page)
    .getByRole("button", { name: "Fechar lembrete", exact: true })
    .click();
  await expect.poll(() => pending(f.stranger, f.individual.id).total).toBe(1);
});
test("already open RSVP keeps priority and is not modified by the reminder", async ({
  page,
}) => {
  const setting = (id: string, version: number, enabled: boolean) =>
    db.rpc(f.admin, "portal_reminder_settings", {
      p_event: f.event,
      p_kind: "PUBLICATION",
      p_source: id,
      p_version: version,
      p_enabled: enabled,
    });
  setting(old, 0, false);
  setting(recent, 0, false);
  const before = db.sql(
    `select jsonb_agg(to_jsonb(r) order by id)::text from rsvps r`,
  );
  await guest(page);
  await page
    .getByRole("button", { name: "Sua presença está confirmada.", exact: true })
    .click();
  const rsvp = page.getByRole("dialog", {
    name: "Sua presença faz parte da nossa história",
    exact: true,
  });
  await expect(rsvp).toBeVisible();
  setting(old, 1, true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(dialog(page)).toHaveCount(0);
  await rsvp.getByRole("button", { name: "Fechar modal", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  expect(
    db.sql(`select jsonb_agg(to_jsonb(r) order by id)::text from rsvps r`),
  ).toBe(before);
});
test("standalone session restoration uses server receipts without notification permission", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      const result = original(query);
      if (query === "(display-mode: standalone)")
        Object.defineProperty(result, "matches", { value: true });
      return result;
    };
  });
  await guest(page);
  await expect(dialog(page)).toBeVisible();
  await dialog(page)
    .getByRole("button", { name: "Fechar lembrete", exact: true })
    .click();
  await expect(dialog(page, "Lembrete histórico recente")).toBeVisible();
  await page.reload();
  await expect(dialog(page, "Lembrete histórico recente")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});
test("profile confirmation must finish before presenting a reminder", async ({
  page,
}) => {
  db.sql(`update guests set profile_confirmed_at=null where id='${f.a.id}'`);
  try {
    await guest(page);
    const profile = page.getByRole("dialog", {
      name: "💙 Antes de continuar, confirme seus dados!",
      exact: true,
    });
    await expect(profile).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    expect(
      db.sql("select count(*) from notification_private.modal_receipts").trim(),
    ).toBe("0");
    await profile.getByLabel("WhatsApp", { exact: true }).fill("62999994778");
    await profile
      .getByLabel("E-mail", { exact: true })
      .fill("guest@example.test");
    await profile
      .getByRole("button", { name: "Confirmar", exact: true })
      .click();
    await expect(profile).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();
  } finally {
    db.sql(
      `update guests set profile_confirmed_at=clock_timestamp() where id='${f.a.id}'`,
    );
  }
});

import { describe, it, expect } from "vitest";
import {
  inlineParts,
  reminderBlocks,
  pendingSchema,
  settingsSchema,
} from "../src/features/notifications/portal/domain";
import { hasOther, registerModal } from "../src/components/modalPresence";
import {
  activitySentence,
  parseActivityPage,
} from "../src/features/activity/domain";
const id = "00000000-0000-4000-8000-000000000001";
describe("existing publications in the guest portal", () => {
  it("preserves paragraphs, bold, emoji and literal unsafe markup", () => {
    const text = "Olá 💙\n\n**Importante** <script>unsafe</script>";
    const parts = inlineParts(text);
    expect(parts.map((p) => p.text).join("")).toBe(text.replaceAll("**", ""));
    expect(parts.find((p) => p.bold)?.text).toBe("Importante");
    expect(parts.every((p) => !p.url)).toBe(true);
  });
  it("only makes HTTPS links actionable", () => {
    const parts = inlineParts(
      "https://example.test/info javascript:bad http://example.test",
    );
    expect(parts.filter((p) => p.url).map((p) => p.url)).toEqual([
      "https://example.test/info",
    ]);
  });
  it("reuses original images without changing aspect or creating content", () => {
    expect(
      reminderBlocks(
        "Antes\n![Convite](https://example.test/image.png)\nDepois",
      ),
    ).toEqual([
      { text: "Antes\n" },
      { image: "https://example.test/image.png", alt: "Convite" },
      { text: "\nDepois" },
    ]);
    expect(reminderBlocks("![Não carregar](javascript:bad)")).toEqual([
      { text: "![Não carregar](javascript:bad)" },
    ]);
    expect(reminderBlocks("")).toEqual([]);
  });
  it("validates bounded pending DTO and per-source settings", () => {
    expect(pendingSchema.parse({ total: 0, items: [] })).toEqual({
      total: 0,
      items: [],
    });
    expect(() => pendingSchema.parse({ total: -1, items: [] })).toThrow();
    expect(() =>
      pendingSchema.parse({ total: 1, items: [{ id: "bad" }] }),
    ).toThrow();
    expect(
      settingsSchema.parse([
        { kind: "RULE", id, enabled: false, version: 1 },
      ])[0].enabled,
    ).toBe(false);
    expect(() =>
      settingsSchema.parse([{ kind: "RULE", id, enabled: "true", version: 1 }]),
    ).toThrow();
  });
  it("prioritizes other modals, with balanced cleanup and no self blocking", () => {
    expect(hasOther()).toBe(false);
    const own = registerModal("reminder", true);
    expect(hasOther()).toBe(false);
    const first = registerModal("profile"),
      second = registerModal("rsvp");
    expect(hasOther()).toBe(true);
    first();
    expect(hasOther()).toBe(true);
    second();
    expect(hasOther()).toBe(false);
    own();
    expect(hasOther()).toBe(false);
  });
  it.each([
    ["REMINDER_PRESENTED", "visualizou"],
    ["REMINDER_DISMISSED", "fechou"],
  ])("records %s without claiming full reading", (kind, verb) => {
    const page = parseActivityPage({
      items: [
        {
          id,
          event_id: id,
          created_at: "2026-12-01T13:00:00Z",
          kind,
          historical: false,
          guest_id: id,
          guest_name: "Pessoa",
          invitation_name: null,
          status: null,
          previous_status: null,
          actor_role: "GUEST",
          actor_guest_id: id,
          actor_name: "Pessoa",
          access_mode: "LINK",
          device: null,
          ip: null,
          editable: false,
          reminder_title: "Faltam 15 dias",
        },
      ],
      next: null,
    });
    const sentence = activitySentence(page.items[0]);
    expect(sentence.action).toContain(verb);
    expect(sentence.action).toContain("Faltam 15 dias");
    expect(sentence.action).not.toContain("leu");
  });
});

it("keeps only dismissal identifiers pending until the backend acknowledges", async () => {
  const { MutationQueue } = await import("../src/storage/queue");
  const store = new Map<string, string>();
  const storage = {
    getItem: async (key: string) => store.get(key) || null,
    setItem: async (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: async (key: string) => {
      store.delete(key);
    },
  };
  const queue = new MutationQueue(storage, "session-scope");
  await queue.enqueue({
    mutationId: id,
    type: "REMINDER_DISMISS",
    payload: { guest_id: id, message_id: id },
    createdAt: "2026-12-01T13:00:00Z",
    attempts: 0,
    lastError: null,
  });
  expect(
    (
      await queue.flushDetailed(async () => {
        throw Error("offline");
      })
    ).remaining,
  ).toBe(1);
  const restored = new MutationQueue(storage, "session-scope");
  expect((await restored.list())[0].payload).toEqual({
    guest_id: id,
    message_id: id,
  });
  expect((await restored.flushDetailed(async () => undefined)).remaining).toBe(
    0,
  );
});

import { describe, it, expect } from "vitest";
import {
  afterSchema,
  afterLocation,
  normalizedSearch,
} from "../src/features/after/domain";
import { mapsEmbedUrl } from "../src/features/location/transportLinks";
import { locationChoices } from "../src/features/location/locationNavigation";
import {
  activitySentence,
  parseActivityPage,
  type GuestActivity,
} from "../src/features/activity/domain";
const content = {
  name: "Airbnb",
  venue_name: "AnaLu Eventos e Decorações",
  message: "Parágrafo 1\n\nParágrafo 2",
  address: null,
  location_url: null,
  gps_url: null,
  latitude: null,
  longitude: null,
  version: 1,
};
const event = {
  id: "event",
  title: "Wedding",
  starts_at: "2026-12-15T19:00:00Z",
  timezone: "America/Sao_Paulo",
  venue_name: "Villarejo",
  address: "Endereço original",
  latitude: -16,
  longitude: -49,
  gps_url: "https://waze.com/original",
};
describe("After", () => {
  it("keeps the screen name independent of the configured location title", () => {
    const configured = afterSchema.parse({
      ...content,
      venue_name: "Outro espaço",
    });
    expect(configured.name).toBe("Airbnb");
    expect(afterLocation(configured, event).venue_name).toBe("Outro espaço");
    expect(
      afterLocation({ ...configured, name: "Outro nome da tela" }, event)
        .venue_name,
    ).toBe("Outro espaço");
  });
  it("defaults the new field for older snapshots and validates its own text limit", () => {
    const { venue_name, ...legacy } = content;
    expect(afterSchema.parse(legacy).venue_name).toBe(venue_name);
    for (const value of ["", "   ", "x".repeat(121), null])
      expect(() =>
        afterSchema.parse({ ...content, venue_name: value }),
      ).toThrow();
    expect(
      afterSchema.parse({ ...content, venue_name: "  Espaço 💙  " }).venue_name,
    ).toBe("Espaço 💙");
  });
  it.each([
    "Laís Lorrane",
    "LAIS LORRANE",
    "  Lais   Lorrane ",
    "Lai\u0301s Lorrane",
  ])("searches formatting and Unicode equivalents %s", (name) =>
    expect(normalizedSearch(name)).toBe("lais lorrane"),
  );
  it("preserves literal message paragraphs without HTML interpretation", () =>
    expect(
      afterSchema.parse({
        ...content,
        message: "<script>literal</script>\n\nTexto",
      }).message,
    ).toBe("<script>literal</script>\n\nTexto"));
  it("does not carry original Local data into an empty independent location", () => {
    const before = JSON.stringify(event);
    const location = afterLocation(content, event);
    expect(location.address).toBe(null);
    expect(location.gps_url).toBe(null);
    expect(location.latitude).toBe(null);
    expect(location.venue_name).toBe("AnaLu Eventos e Decorações");
    expect(JSON.stringify(event)).toBe(before);
    expect(locationChoices(location)).toEqual([]);
  });
  it("reuses location choices with a configured map link, no unsafe URLs", () => {
    const c = {
      ...content,
      address: "Outro endereço",
      location_url: "https://maps.google.com/custom",
    };
    const location = afterLocation(c, event);
    expect(locationChoices(location, c.location_url)[0]?.url).toBe(
      c.location_url,
    );
    expect(locationChoices(location, "javascript:bad")[0]?.url).toContain(
      encodeURIComponent(c.address),
    );
  });
  it("uses coordinate-only maps without modifying the default Local embed", () => {
    expect(mapsEmbedUrl(event, "key")).toContain(
      encodeURIComponent("Villarejo, Endereço original"),
    );
    expect(mapsEmbedUrl(event, "key", "-17,-48")).toContain("-17%2C-48");
  });
  it("validates management selections as UUIDs and forbids empty navigation names", () => {
    expect(() => afterSchema.parse({ ...content, name: "" })).toThrow();
    expect(() =>
      afterSchema.parse({
        ...content,
        management: {
          visibility: "SELECTED",
          release_at: null,
          guest_ids: ["name-not-id"],
        },
      }),
    ).toThrow();
  });
  it("renders the historical screen name independently of future configuration", () => {
    const a = {
      kind: "AFTER",
      screen_name: "Airbnb",
      created_at: "2026-12-01T02:08:00Z",
      guest_name: "Pessoa",
      actor_role: "GUEST",
    } as GuestActivity;
    expect(activitySentence(a).action).toContain("AIRBNB");
    expect(activitySentence({ ...a, screen_name: "After" }).action).toContain(
      "AFTER",
    );
    expect(activitySentence(a).suffix).toContain("30/11/2026 às 23:08");
  });
  it("accepts old history entries without a screen_name and new AFTER entries", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const row = {
      id,
      event_id: id,
      kind: "AFTER",
      screen_name: "Airbnb",
      created_at: "2026-12-01T02:08:00Z",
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
      editable: true,
    };
    expect(
      parseActivityPage({ items: [row], next: null }).items[0]?.screen_name,
    ).toBe("Airbnb");
    const { screen_name, ...old } = row;
    expect(screen_name).toBeTruthy();
    expect(
      parseActivityPage({ items: [{ ...old, kind: "LOCAL" }], next: null })
        .items,
    ).toHaveLength(1);
  });
});

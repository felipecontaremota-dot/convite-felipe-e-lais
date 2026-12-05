import { expect, it } from "vitest";
import type { Snapshot } from "../src/types/domain";
import { afterSchema } from "../src/features/after/domain";
import {
  selectedAirbnbGuests,
  hasAirbnbTag,
} from "../src/features/guests/airbnbTag";
import { listGuests } from "../src/features/guests/adminDomain";
import {
  guestExportRows,
  type GuestExportData,
} from "../src/features/guests/guestExport";
import { filteredGuestExportRows } from "../src/features/guests/guestExportFilters";
import { guestPdfRows } from "../src/features/guests/guestPdfData";
import { guestPdf } from "../src/features/guests/guestPdf";
import { guestWorkbook } from "../src/features/guests/guestWorkbook";
import { readPdf, pdfMonogram } from "./support/pdf";
import { readSheet } from "read-excel-file/node";
const a = "00000000-0000-4000-8000-000000000011",
  b = "00000000-0000-4000-8000-000000000012",
  c = "00000000-0000-4000-8000-000000000013";
const content = afterSchema.parse({
  name: "Outro nome da tela",
  venue_name: "Outro espaço",
  message: "",
  address: null,
  location_url: null,
  gps_url: null,
  latitude: null,
  longitude: null,
  version: 1,
  management: {
    visibility: "SELECTED",
    release_at: "2099-01-01T00:00:00Z",
    guest_ids: [a, c],
  },
});
const data = {
  role: "ADMIN",
  event: { id: "e" },
  invitations: [
    { id: "f", event_id: "e", name: "Família Silva", kind: "FAMILY" },
    { id: "i", event_id: "e", name: "Carla", kind: "INDIVIDUAL" },
  ],
  contacts: [],
  rsvps: [a, b, c].map((guest_id) => ({
    event_id: "e",
    guest_id,
    status: "CONFIRMED",
  })),
  guests: [
    {
      id: c,
      event_id: "e",
      invitation_id: "i",
      name: "Carla",
      group_label: "Convidado(a) do noivo",
    },
    {
      id: b,
      event_id: "e",
      invitation_id: "f",
      name: "Bruno",
      group_label: "Familiar da noiva",
    },
    {
      id: a,
      event_id: "e",
      invitation_id: "f",
      name: "Ágata",
      group_label: "Familiar da noiva",
      party_role: "MADRINHA",
    },
  ],
} as unknown as GuestExportData;
const selected = selectedAirbnbGuests("ADMIN", content);
const source = { ...data, airbnb_guest_ids: selected };
it("derives the ADMIN tag from the exact saved selection, independent of dates, names and mode", () => {
  const before = JSON.stringify(content);
  expect(hasAirbnbTag("ADMIN", a, selected)).toBe(true);
  expect(hasAirbnbTag("ADMIN", b, selected)).toBe(false); // Same family, not selected.
  expect(
    selectedAirbnbGuests("ADMIN", {
      ...content,
      management: { ...content.management!, visibility: "ADMINS" },
    }),
  ).toEqual([a, c]);
  expect(
    selectedAirbnbGuests("ADMIN", {
      ...content,
      management: { ...content.management!, guest_ids: [b] },
    }),
  ).toEqual([b]);
  expect(selectedAirbnbGuests("ADMIN", null)).toEqual([]);
  expect(JSON.stringify(content)).toBe(before);
});
it.each(["GUEST", "CEREMONIALIST", undefined] as const)(
  "does not expose the selection or tag to %s",
  (role) => {
    expect(selectedAirbnbGuests(role, content)).toEqual([]);
    expect(hasAirbnbTag(role, a, selected)).toBe(false);
  },
);
it("combines the list filter with existing name/family search without changing canonical ordering", () => {
  expect(listGuests(data, "", "AIRBNB", selected).map((g) => g.id)).toEqual([
    a,
    c,
  ]);
  expect(
    listGuests(data, "ÁGATA", "AIRBNB", selected).map((g) => g.id),
  ).toEqual([a]);
  expect(
    listGuests(data, "Família Silva", "AIRBNB", selected).map((g) => g.id),
  ).toEqual([a]);
  expect(listGuests(data, "", "CONFIRMED", selected)).toHaveLength(3);
  expect(listGuests(data, "", "MADRINHA", selected).map((g) => g.id)).toEqual([
    a,
  ]);
});
it("combines Airbnb with categories/statuses/party while preserving all other tags", () => {
  expect(filteredGuestExportRows(source, ["Airbnb"]).map((r) => r[1])).toEqual([
    "Ágata",
    "Carla",
  ]);
  expect(
    filteredGuestExportRows(source, [
      "Airbnb",
      "Confirmados",
      "Familiar da noiva",
      "Padrinho/Madrinha",
    ]).map((r) => r[1]),
  ).toEqual(["Ágata"]);
  expect(guestExportRows(source, "Família Silva", "AIRBNB")[0][3]).toBe(
    "Familiar da noiva · Airbnb",
  );
  expect(
    guestExportRows(source, "", "ALL").find((r) => r[1] === "Bruno")![3],
  ).toBe("Familiar da noiva");
});
it("ignores injected Airbnb selection in ceremonial export and does not grant any access", () => {
  const staff = { ...source, role: "CEREMONIALIST" as Snapshot["role"] };
  expect(
    guestExportRows(staff, "", "ALL")
      .map((r) => r[3])
      .join(),
  ).not.toContain("Airbnb");
  expect(filteredGuestExportRows(staff, ["Airbnb"])).toEqual([]);
});
it("exports every matching Excel record, not a visible subset, with existing columns and tags", async () => {
  const many = Array.from({ length: 320 }, (_, i) => ({
    ...data.guests[0],
    id: `extra-${i}`,
    name: `Pessoa ${String(i).padStart(3, "0")}`,
  }));
  const all = {
    ...data,
    guests: many,
    airbnb_guest_ids: many.map((g) => g.id),
  };
  const rows = filteredGuestExportRows(all, ["Airbnb"]);
  expect(rows).toHaveLength(320);
  const sheet = await readSheet(
    Buffer.from(await (await guestWorkbook(rows, new Date())).arrayBuffer()),
    "Convidados",
  );
  expect(sheet).toHaveLength(325);
  expect(sheet[5][3]).toBe("Convidado(a) do noivo · Airbnb");
  expect(sheet.at(-1)![1]).toBe("Pessoa 319");
});
it("never adds Airbnb to PDF or removes otherwise eligible guests, retaining existing filters", async () => {
  const before = JSON.stringify(source);
  const rows = guestPdfRows(source, ["Airbnb"]);
  expect(rows.map((r) => r.name)).toEqual(["Ágata", "Bruno", "Carla"]);
  expect(rows).toEqual(guestPdfRows(data, ["Todos"]));
  expect(guestPdfRows(source, ["Airbnb", "Familiar da noiva"])).toEqual(
    guestPdfRows(data, ["Familiar da noiva"]),
  );
  expect(JSON.stringify(rows)).not.toContain("Airbnb");
  const doc = await readPdf(guestPdf(rows, new Date(), pdfMonogram));
  expect(doc.map((page) => page.text).join(" ")).not.toContain("Airbnb");
  expect(doc.map((page) => page.text).join(" ")).toContain("Bruno");
  expect(JSON.stringify(source)).toBe(before);
});

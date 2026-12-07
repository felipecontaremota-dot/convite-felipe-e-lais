import { describe, it, expect } from "vitest";
import {
  thanksSubject,
  thanksBody,
  thanksTemplate,
  thanksContentError,
  thanksImageValid,
} from "../supabase/functions/_shared/checkin-thanks-content";
describe("check-in thanks content", () => {
  it("preserves approved copy, paragraphs, emphasis and first name", () => {
    const m = thanksTemplate(
      thanksSubject,
      thanksBody,
      "  Felipe de Sousa Alencar",
    );
    expect(m.title).toBe("Que alegria ter você aqui com a gente! 💙💍");
    expect(m.text.startsWith("Olá, Felipe! 🥰")).toBe(true);
    expect(m.html).toContain("<strong>Felipe!</strong>");
    expect(m.html).toContain(
      "<em>15 de dezembro de 2026 — Um dia para guardar para sempre na memória e no coração.</em>",
    );
    expect(m.html.match(/<p style="margin:0/g)).toHaveLength(12);
    expect(m.html).not.toContain("{{nome}}");
    expect(m.text).not.toContain("**");
  });
  it("escapes names and content without interpreting names as formatting", () => {
    const m = thanksTemplate(thanksSubject, thanksBody, "<img src=x>");
    expect(m.html).not.toContain("<img src=x>");
    expect(m.html).toContain("&lt;img");
    const n = thanksTemplate(thanksSubject, thanksBody, "**Fulano**");
    expect(n.html).toContain("**Fulano**");
    expect(thanksTemplate(thanksSubject, thanksBody, "A$&").text).toContain(
      "Olá, A$&!",
    );
  });
  it("optional image has no broken element or empty block", () => {
    expect(
      thanksTemplate(thanksSubject, thanksBody, "Maria").html,
    ).not.toContain("<img");
    const url =
      "https://example.supabase.co/storage/v1/object/public/convites-assets/thanks.png";
    expect(
      thanksTemplate(thanksSubject, thanksBody, "Maria", url).html,
    ).toContain(`src="${url}"`);
  });
  it("restricts artwork to this project's public assets without credentials or redirects", () => {
    const b = "https://example.supabase.co";
    expect(thanksImageValid("", b)).toBe(true);
    expect(
      thanksImageValid(
        `${b}/storage/v1/object/public/convites-assets/a.png`,
        b,
      ),
    ).toBe(true);
    for (const u of [
      "http://example.supabase.co/a",
      "https://other.supabase.co/storage/v1/object/public/convites-assets/a.png",
      `${b}/storage/v1/object/public/private/a.png`,
      `${b}/storage/v1/object/public/convites-assets/a.png?token=x`,
    ])
      expect(thanksImageValid(u, b)).toBe(false);
  });
  it("validates placeholders and header injection", () => {
    expect(thanksContentError(thanksSubject, thanksBody)).toBe("");
    for (const b of ["", "{{email}}", "{{nome}} {{senha}}"])
      expect(thanksContentError(thanksSubject, b)).not.toBe("");
    expect(thanksContentError("Bad\nBcc: x", thanksBody)).not.toBe("");
  });
});

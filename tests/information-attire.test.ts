import { expect, it } from "vitest";
import { informationAttire } from "../src/features/guests/informationAttire";
import type { Promotion } from "../src/features/weddingParty/types";
const promotion = (role: Promotion["role"], guest_id = "own"): Promotion => ({
  role,
  guest_id,
  cycle_id: "cycle",
  accepted_at: null,
  completed_at: null,
});
const description = (value: ReturnType<typeof informationAttire>) =>
  value.description.map((p) => p.text).join("");
it("keeps the exact general guidance and requested bold text", () => {
  const result = informationAttire("own", null);
  expect(result.title).toBe("👔 4. VESTIMENTA: VENHA COMO SE SENTIR MELHOR!");
  expect(result.introduction).toBe(
    "Você é nosso convidado e queremos que esteja muito confortável, então, venha como se sentir melhor!",
  );
  expect(description(result)).toBe(
    "Pedimos apenas que não use roupas em tons de azul e cinza, pois reservamos essas cores para nossos queridos padrinhos e madrinhas. 💙",
  );
  expect(result.description.filter((p) => p.bold).map((p) => p.text)).toEqual([
    "azul e cinza",
  ]);
});
it("uses only the authenticated guest's PADRINHO role without requiring letter acceptance", () => {
  const result = informationAttire("own", promotion("PADRINHO"));
  expect(result.title).toBe(
    "👔 4. VESTIMENTA: UM TRAJE ESPECIAL PARA NOSSOS PADRINHOS!",
  );
  expect(result.introduction).toBe(
    "Você é nosso padrinho, por isso queremos que esteja muito elegante, quase tanto quanto o noivo!",
  );
  expect(description(result)).toBe(
    "Assim, para você, reservamos um traje composto por terno cinza-claro, camisa social branca, gravata em tons de azul serenity ou azul-claro e sapatos sociais pretos.",
  );
  expect(result.description.filter((p) => p.bold).map((p) => p.text)).toEqual([
    "cinza-claro",
    "azul serenity ou azul-claro",
  ]);
  expect(description(result)).not.toContain("não use");
});
it("uses only the authenticated guest's MADRINHA role", () => {
  const result = informationAttire("own", promotion("MADRINHA"));
  expect(result.title).toBe(
    "👗 4. VESTIMENTA: UM TRAJE ESPECIAL PARA NOSSAS MADRINHAS!",
  );
  expect(result.introduction).toBe(
    "Você é nossa madrinha, por isso queremos que esteja muito elegante, quase tanto quanto a noiva!",
  );
  expect(description(result)).toBe(
    "Assim, para você, reservamos um traje composto por vestido longo, em tons de azul serenity ou azul-claro, preferencialmente liso, sem estampas, com modelo e tecido de sua preferência.",
  );
  expect(result.description.filter((p) => p.bold).map((p) => p.text)).toEqual([
    "azul serenity ou azul-claro",
  ]);
  expect(description(result)).not.toContain("não use");
});
it.each(["PADRINHO", "MADRINHA"] as const)(
  "never inherits a family member's %s classification",
  (role) => {
    expect(informationAttire("own", promotion(role, "another-member"))).toEqual(
      informationAttire("own", null),
    );
    expect(informationAttire(undefined, promotion(role))).toEqual(
      informationAttire("own", null),
    );
    expect(informationAttire(null, promotion(role))).toEqual(
      informationAttire("own", null),
    );
  },
);
it("follows the current promotion, including revocation, without a separate classification", () => {
  const before = promotion("PADRINHO");
  const saved = JSON.stringify(before);
  expect(informationAttire("own", before).title).toContain("PADRINHOS!");
  expect(
    informationAttire("own", { ...before, cycle_id: "new", role: "MADRINHA" })
      .title,
  ).toContain("MADRINHAS!");
  expect(informationAttire("own", null).title).toContain("VENHA COMO");
  expect(JSON.stringify(before)).toBe(saved);
});

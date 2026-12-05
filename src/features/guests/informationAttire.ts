import type { Promotion } from "../weddingParty/types";

type Segment = { text: string; bold?: true };
export interface InformationAttire {
  title: string;
  introduction: string;
  description: readonly Segment[];
}
const general: InformationAttire = {
  title: "👔 4. VESTIMENTA: VENHA COMO SE SENTIR MELHOR!",
  introduction:
    "Você é nosso convidado e queremos que esteja muito confortável, então, venha como se sentir melhor!",
  description: [
    { text: "Pedimos apenas que não use roupas em tons de " },
    { text: "azul e cinza", bold: true },
    {
      text: ", pois reservamos essas cores para nossos queridos padrinhos e madrinhas. 💙",
    },
  ],
};
const padrinho: InformationAttire = {
  title: "👔 4. VESTIMENTA: UM TRAJE ESPECIAL PARA NOSSOS PADRINHOS!",
  introduction:
    "Você é nosso padrinho, por isso queremos que esteja muito elegante, quase tanto quanto o noivo!",
  description: [
    { text: "Assim, para você, reservamos um traje composto por terno " },
    { text: "cinza-claro", bold: true },
    { text: ", camisa social branca, gravata em tons de " },
    { text: "azul serenity ou azul-claro", bold: true },
    { text: " e sapatos sociais pretos." },
  ],
};
const madrinha: InformationAttire = {
  title: "👗 4. VESTIMENTA: UM TRAJE ESPECIAL PARA NOSSAS MADRINHAS!",
  introduction:
    "Você é nossa madrinha, por isso queremos que esteja muito elegante, quase tanto quanto a noiva!",
  description: [
    {
      text: "Assim, para você, reservamos um traje composto por vestido longo, em tons de ",
    },
    { text: "azul serenity ou azul-claro", bold: true },
    {
      text: ", preferencialmente liso, sem estampas, com modelo e tecido de sua preferência.",
    },
  ],
};
// The existing promotion is already active and authorized by wedding_party_state.
// Never inherit another family member's role, infer gender or cache a second classification.
export function informationAttire(
  guestId: string | null | undefined,
  promotion: Promotion | null,
): InformationAttire {
  if (!guestId || promotion?.guest_id !== guestId) return general;
  return promotion.role === "PADRINHO"
    ? padrinho
    : promotion.role === "MADRINHA"
      ? madrinha
      : general;
}

import { adminRsvpStatus } from "./adminGuestStatus";
import { z } from "zod";
import type { Snapshot, Guest } from "../../types/domain";
import { normalizePhone } from "../../utils/security";
export const GROUPS = [
  "Familiar da noiva",
  "Familiar do noivo",
  "Convidado(a) da noiva",
  "Convidado(a) do noivo",
];
export const RSVP_LABELS = {
  PENDING: "Pendente",
  CONFIRMED: "Confirmado",
  DECLINED: "Não irá",
};
export function brazilPhone(value: string) {
  const digits = normalizePhone(value);
  return [12, 13].includes(digits.length) && digits.startsWith("55")
    ? digits.slice(2)
    : digits;
}
export function formatPhone(value: string) {
  const p = brazilPhone(value);
  // Do not silently truncate a pasted/legacy phone; validation must reject it.
  if (p.length > 11) return value;
  if (!p) return "";
  if (p.length < 3) return `(${p}`;
  const prefix = `(${p.slice(0, 2)}) `;
  const rest = p.slice(2);
  if (rest.length <= 8)
    return (
      prefix + rest.slice(0, 4) + (rest.length > 4 ? "-" + rest.slice(4) : "")
    );
  return (
    prefix + rest.slice(0, 1) + " " + rest.slice(1, 5) + "-" + rest.slice(5)
  );
}
export const guestContact = z.object({
  email: z.union([z.literal(""), z.string().email()]),
  whatsapp: z.string().regex(/^(?:[0-9]{10,11})?$/),
});
export function listGuests(
  data: Pick<Snapshot, "guests" | "invitations" | "rsvps"> | null,
  search: string,
  filter: string,
  airbnbIds: readonly string[] = [],
): Guest[] {
  const query = search.toLocaleLowerCase("pt-BR");
  return (data?.guests || [])
    .filter(
      (g) =>
        `${g.name} ${data?.invitations.find((i) => i.id === g.invitation_id)?.name || ""}`
          .toLocaleLowerCase("pt-BR")
          .includes(query) &&
        (filter === "ALL" ||
          (filter === "AIRBNB"
            ? airbnbIds.includes(g.id)
            : filter === "PADRINHO" || filter === "MADRINHA"
              ? g.party_role === filter
              : filter === "WEDDING_PARTY"
                ? g.party_role === "PADRINHO" || g.party_role === "MADRINHA"
                : g.group_label === filter ||
                  (filter === "SENT"
                    ? !!g.invitation_sent
                    : filter === "UNSENT"
                      ? !g.invitation_sent
                      : adminRsvpStatus(
                          data?.rsvps.find((r) => r.guest_id === g.id),
                        ) === filter))),
    )
    .sort((a, b) =>
      a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }),
    );
}
export function expectedGuests(data: Snapshot, ids: string[]) {
  return ids.map((id) => {
    const g = data.guests.find((g) => g.id === id)!;
    return {
      id,
      version: g.version,
      invitation_version: data.invitations.find(
        (i) => i.id === g.invitation_id,
      )!.version,
    };
  });
}

// Match the list search: ignore case, but preserve accents in personal names.
export function hasDuplicateGuestName(
  guests: Guest[],
  name: string,
  ownId?: string,
) {
  const normalize = (value: string) =>
    value.trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
  const normalized = normalize(name);
  return guests.some(
    (guest) => guest.id !== ownId && normalize(guest.name) === normalized,
  );
}

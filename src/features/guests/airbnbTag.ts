import type { Snapshot } from "../../types/domain";
import type { AfterContent } from "../after/domain";

// Classification comes only from the existing ADMIN-only After selection.
export function selectedAirbnbGuests(
  role: Snapshot["role"] | undefined,
  content: AfterContent | null,
): readonly string[] {
  return role === "ADMIN" ? content?.management?.guest_ids || [] : [];
}
export function hasAirbnbTag(
  role: Snapshot["role"] | undefined,
  guestId: string,
  selected: readonly string[] = [],
) {
  return role === "ADMIN" && selected.includes(guestId);
}

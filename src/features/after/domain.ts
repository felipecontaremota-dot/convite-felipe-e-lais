import { z } from "zod";
import type { WeddingEvent } from "../../types/domain";
const text = z.string().nullable();
export const afterSchema = z.object({
  name: z.string().min(1).max(32),
  venue_name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .default("AnaLu Eventos e Decorações"),
  message: z.string().max(4000),
  address: text,
  location_url: text,
  gps_url: text,
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  version: z.number().int(),
  management: z
    .object({
      visibility: z.enum(["ADMINS", "SELECTED", "CONFIRMED", "ALL"]),
      release_at: text,
      guest_ids: z.array(z.string().uuid()),
    })
    .optional(),
});
export type AfterContent = z.infer<typeof afterSchema>;
export const normalizedSearch = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/\s+/g, " ")
    .trim();
export function afterLocation(
  c: AfterContent,
  event: WeddingEvent,
): WeddingEvent {
  return {
    ...event,
    venue_name: c.venue_name,
    address: c.address,
    latitude: c.latitude,
    longitude: c.longitude,
    gps_url: c.gps_url,
  };
}

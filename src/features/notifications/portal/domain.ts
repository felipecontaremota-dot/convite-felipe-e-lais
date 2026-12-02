import { z } from "zod";
import { safeHttps } from "../../../utils/security";
export const reminderSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  content: z.string(),
  published_at: z.string(),
});
export const pendingSchema = z.object({
  total: z.number().int().nonnegative(),
  items: z.array(reminderSchema).max(20),
});
export const settingsSchema = z.array(
  z.object({
    kind: z.enum(["RULE", "SCHEDULE", "PUBLICATION"]),
    id: z.string().uuid(),
    enabled: z.boolean(),
    version: z.number().int(),
  }),
);
export type PortalReminder = z.infer<typeof reminderSchema>;
export type ModalSetting = z.infer<typeof settingsSchema>[number];
export type SourceKind = ModalSetting["kind"];
export type InlinePart = { text: string; bold?: boolean; url?: string };
export function inlineParts(value: string, bold = false): InlinePart[] {
  const chunks = value
    .split(/(\*\*[^*]+\*\*|https:\/\/[^\s<>"']+)/g)
    .filter(Boolean);
  return chunks.flatMap((chunk) =>
    chunk.startsWith("**") && chunk.endsWith("**")
      ? inlineParts(chunk.slice(2, -2), true)
      : [
          {
            text: chunk,
            bold,
            url: chunk.startsWith("https://")
              ? safeHttps(chunk) || undefined
              : undefined,
          },
        ],
  );
}
export function reminderBlocks(value: string) {
  const blocks: ({ text: string } | { image: string; alt: string })[] = [];
  const pattern = /!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)/g;
  let start = 0;
  for (const m of value.matchAll(pattern)) {
    const image = safeHttps(m[2]);
    if (!image) continue;
    if (m.index! > start) blocks.push({ text: value.slice(start, m.index) });
    blocks.push({ image, alt: m[1]! });
    start = m.index! + m[0].length;
  }
  if (start < value.length) blocks.push({ text: value.slice(start) });
  return blocks.filter((b) => !("text" in b) || !!b.text.trim());
}

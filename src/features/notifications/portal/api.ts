import { supabase, eventId } from "../../../lib/supabase";
import { AppError } from "../../../lib/errors";
import { pendingSchema, settingsSchema, type SourceKind } from "./domain";
export async function pendingReminders(guest: string, signal?: AbortSignal) {
  if (!supabase) return { items: [], total: 0 };
  const request = supabase.rpc("portal_reminders", {
    p_event: eventId,
    p_action: "PENDING",
    p_guest: guest,
  });
  const { data, error } = await (signal
    ? request.abortSignal(signal)
    : request);
  if (error)
    throw new AppError("Não foi possível consultar os lembretes agora.");
  return pendingSchema.parse(data);
}
export async function presentReminder(guest: string, message: string) {
  if (!supabase) throw new AppError("Conecte-se para continuar.");
  const { error } = await supabase.rpc("portal_reminders", {
    p_event: eventId,
    p_action: "PRESENT",
    p_guest: guest,
    p_message: message,
  });
  if (error) throw new AppError("Este lembrete não está mais disponível.");
}
export async function modalSettings(signal?: AbortSignal) {
  if (!supabase) return [];
  const request = supabase.rpc("portal_reminder_settings", {
    p_event: eventId,
  });
  const { data, error } = await (signal
    ? request.abortSignal(signal)
    : request);
  if (error)
    throw new AppError("Não foi possível consultar a exibição dos lembretes.");
  return settingsSchema.parse(data);
}
export async function saveModalSetting(
  kind: SourceKind,
  id: string,
  version: number,
  enabled: boolean,
) {
  if (!supabase) throw new AppError("Conecte-se para continuar.");
  const { data, error } = await supabase.rpc("portal_reminder_settings", {
    p_event: eventId,
    p_kind: kind,
    p_source: id,
    p_version: version,
    p_enabled: enabled,
  });
  if (error)
    throw new AppError(
      error.message.includes("changed")
        ? "A configuração mudou. Atualize antes de salvar."
        : "Não foi possível salvar a exibição do lembrete.",
    );
  return settingsSchema.parse(data);
}

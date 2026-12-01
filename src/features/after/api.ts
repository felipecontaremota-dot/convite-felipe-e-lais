import { supabase, eventId } from "../../lib/supabase";
import { AppError } from "../../lib/errors";
import { afterSchema, type AfterContent } from "./domain";
export async function fetchAfter(
  signal?: AbortSignal,
): Promise<AfterContent | null> {
  if (!supabase) return null;
  const request = supabase.rpc("after_snapshot", { p_event: eventId });
  const { data, error } = await (signal
    ? request.abortSignal(signal)
    : request);
  if (error)
    throw new AppError("Não foi possível atualizar as informações agora.");
  return afterSchema.nullable().parse(data);
}
export async function saveAfter(
  version: number,
  values: Record<string, unknown>,
) {
  if (!supabase) throw new AppError("Conecte-se para salvar.");
  const { data, error } = await supabase.rpc("after_save", {
    p_event: eventId,
    p_version: version,
    p_values: values,
  });
  if (error)
    throw new AppError(
      error.message.includes("changed")
        ? "A configuração mudou. Atualize antes de salvar."
        : error.message.includes("unauthorized")
          ? "Acesso não autorizado."
          : "Confira os campos e os convidados selecionados.",
    );
  return afterSchema.parse(data);
}

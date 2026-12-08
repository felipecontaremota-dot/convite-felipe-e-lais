import { parseActivityPage } from "../features/activity/domain";
import { simpleError } from "../features/planning/simpleDomain";
import type { InvitationSendResult } from "../features/guests/invitationDelivery";
import { validMessageId } from "../features/messages/recipients";
import { supabase, eventId } from "../lib/supabase";
import {
  administrativeError,
  guestDeletionError,
  AppError,
  AuthError,
  NetworkError,
} from "../lib/errors";
import type {
  OfflineMutation,
  Snapshot,
  Ticket,
  ProfileMutationType,
} from "../types/domain";
import { invitationCode, invitationPin } from "../utils/security";
async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  if (!supabase)
    throw new AppError(
      "O convite ainda não está disponível. Tente novamente mais tarde.",
    );
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const deletingGuest =
      fn === "admin_action" &&
      ["GUEST_DELETE", "GUEST_DELETE_BATCH"].includes(String(args.p_action));
    if (deletingGuest) {
      // Technical code only: no payload, names, contacts, credentials or SQL detail.
      console.warn("guest_deletion_failed", {
        action: args.p_action,
        code: error.code,
      });
      const message = guestDeletionError(error.code);
      if (message) throw new AppError(message, error.code);
    }
    if (
      error.message.includes("Failed to fetch") ||
      error.message.includes("Network")
    )
      throw new NetworkError();
    if (error.message.includes("ticket_exists"))
      throw new AppError(
        "Seu QR Code já foi emitido em outro dispositivo. Para utilizá-lo neste aparelho, será necessário substituir o código anterior.",
        "TICKET_REPLACEMENT_REQUIRED",
      );
    if (error.message.includes("ticket_changed"))
      throw new AppError(
        "O QR Code foi alterado em outro dispositivo. Atualize os dados e confirme novamente antes de substituir.",
        "TICKET_CHANGED",
      );
    const checkinMessage =
      args.p_type === "CHECKIN_CREATE" || args.p_type === "CHECKIN_REVERT"
        ? error.message.includes("not confirmed")
          ? "Este convidado não está confirmado para entrada. O RSVP não foi alterado."
          : error.message.includes("inactive invitation")
            ? "Este convite está inativo ou arquivado."
            : error.message.includes("invalid QR")
              ? "QR Code inválido, revogado ou não reconhecido."
              : error.message.includes("checkin request")
                ? "Esta tentativa não pode ser reutilizada. Atualize os dados antes de registrar a entrada."
                : null
        : null;
    throw new AppError(
      (fn.startsWith("planning_simple_") && error.message.startsWith("simple_")
        ? simpleError(error.message)
        : null) ||
        checkinMessage ||
        (error.message.includes("unauthorized")
          ? "Acesso não autorizado."
          : error.message.includes("family access required")
            ? "Configure a senha e gere o link da família antes de adicionar membros."
            : error.message.includes("ticket_exists")
              ? "Já existe um convite. Escolha Emitir novo convite para substituir a versão anterior."
              : administrativeError(error.message) ||
                "Não foi possível concluir a operação."),
      error.code,
    );
  }
  return data as T;
}
export const getSnapshot = () =>
  rpc<Snapshot>("app_snapshot", { p_event: eventId });
export const mutate = (item: OfflineMutation) =>
  item.type === "REMINDER_DISMISS"
    ? rpc("portal_reminders", {
        p_event: eventId,
        p_action: "DISMISS",
        p_message: item.payload.message_id,
        p_guest: item.payload.guest_id,
      })
    : rpc("app_mutate", {
        p_event: eventId,
        p_mutation: item.mutationId,
        p_type: item.type,
        p_payload: item.payload,
      });
// Same authenticated RPC, online-only so no draft is mistaken for server confirmation.
export const profileMutation = (
  type: ProfileMutationType,
  mutationId: string,
  payload: Record<string, unknown>,
) =>
  rpc("app_mutate", {
    p_event: eventId,
    p_mutation: mutationId,
    p_type: type,
    p_payload: payload,
  });
export const adminAction = (action: string, payload: Record<string, unknown>) =>
  rpc<Record<string, unknown>>("admin_action", {
    p_event: eventId,
    p_action: action,
    p_payload: payload,
  });
export const issueTicket = (guest: string, regenerate = false) =>
  rpc<Ticket>("issue_ticket", {
    p_event: eventId,
    p_guest: guest,
    p_regenerate: regenerate,
  });
export const replaceTicket = (guest: string, expected: string) =>
  rpc<Ticket>("replace_ticket", {
    p_event: eventId,
    p_guest: guest,
    p_expected_credential: expected,
  });
export const accessMessages = {
  link: "Este link de convite é inválido ou não está mais ativo.",
  unavailable: "Este convite não está mais disponível.",
  password: "Senha inválida.",
  namePassword: "Nome ou senha inválidos.",
  staff:
    "Você está conectado em uma conta administrativa. Saia dessa conta ou abra o convite em outro navegador/dispositivo.",
  identifyTechnical:
    "Não foi possível carregar o convite agora. Tente novamente.",
  redeemTechnical: "Não foi possível abrir o convite agora. Tente novamente.",
};
export interface LinkedInvitation {
  linked: true;
  invitation_id?: string;
}
export interface IdentifiedInvitation {
  name: string;
  activated: boolean;
}
export async function invitationAccess(
  code: string | null,
  pin?: string,
  name?: string,
  requestId?: string,
): Promise<LinkedInvitation | IdentifiedInvitation> {
  const technical =
    pin === undefined
      ? accessMessages.identifyTechnical
      : accessMessages.redeemTechnical;
  if (
    (code === null &&
      (pin === undefined ||
        typeof name !== "string" ||
        !name.trim() ||
        name.length > 400)) ||
    (code !== null && !invitationCode.safeParse(code).success)
  )
    throw new AuthError(
      code === null
        ? accessMessages.namePassword
        : pin === undefined
          ? accessMessages.link
          : accessMessages.unavailable,
    );
  if (pin !== undefined && !invitationPin.safeParse(pin).success)
    throw new AuthError(
      code === null ? accessMessages.namePassword : accessMessages.password,
    );
  if (!supabase) throw new AppError(technical);
  try {
    const current = await supabase.auth.getSession();
    if (current.error) throw new AppError(technical);
    let session = current.data.session;
    if (!session) {
      const result = await supabase.auth.signInAnonymously();
      if (result.error || !result.data.session) throw new AppError(technical);
      session = result.data.session;
    }
    if (!session.user.is_anonymous) throw new AuthError(accessMessages.staff);
    const { data, error } = await supabase.functions.invoke(
      "redeem-invitation",
      {
        body: {
          ...(code === null ? { action: "name_pin", name } : { code }),
          event_id: eventId,
          ...(requestId ? { request_id: requestId } : {}),
          ...(pin === undefined ? { action: "identify" } : { pin }),
        },
      },
    );
    if (error) {
      const response = "context" in error ? error.context : null;
      const body =
        response instanceof Response
          ? await response.json().catch(() => null)
          : null;
      if (body?.code === "invalid_link")
        throw new AuthError(
          pin === undefined ? accessMessages.link : accessMessages.unavailable,
        );
      if (body?.code === "invalid_credentials")
        throw new AuthError(accessMessages.namePassword);
      if (body?.code === "invalid_password")
        throw new AuthError(
          code === null ? accessMessages.namePassword : accessMessages.password,
        );
      if (body?.code === "staff_session")
        throw new AuthError(accessMessages.staff);
      throw new AppError(technical);
    }
    if (pin !== undefined) {
      // The already deployed legacy Function returns only linked:true.
      // Named entry always requires the exact target from the new contract.
      if (
        code !== null &&
        data?.linked === true &&
        data.invitation_id === undefined
      )
        return { linked: true };
      if (
        data?.linked !== true ||
        typeof data.invitation_id !== "string" ||
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data.invitation_id)
      )
        throw new AppError(technical);
      return { linked: true, invitation_id: data.invitation_id };
    }
    if (typeof data?.name !== "string" || typeof data?.activated !== "boolean")
      throw new AppError(technical);
    return data as IdentifiedInvitation;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(technical);
  }
}
export const identifyInvitation = async (
  code: string,
  requestId?: string,
): Promise<IdentifiedInvitation> =>
  (await invitationAccess(
    code,
    undefined,
    undefined,
    requestId,
  )) as IdentifiedInvitation;
export const redeem = async (
  code: string,
  pin: string,
): Promise<LinkedInvitation> =>
  (await invitationAccess(code, pin)) as LinkedInvitation;
export const redeemByName = async (
  name: string,
  pin: string,
): Promise<LinkedInvitation> =>
  (await invitationAccess(null, pin, name)) as LinkedInvitation;

export interface DispatchResult {
  uncertain?: number;
  sent: number;
  skipped: number;
  failed: number;
  results: { channel: string; status: string; reason?: string }[];
}
export function messageDeliverySummary(
  channels: string[],
  result: DispatchResult,
): string {
  if (result.results.some((r) => r.status === "uncertain"))
    return "Mensagem registrada. O resultado de um envio externo não foi confirmado; não será reenviado automaticamente.";
  const email = result.results.filter((r) => r.channel === "EMAIL");
  if (channels.includes("EMAIL")) {
    if (!email.length)
      return "Mensagem registrada. O processamento do e-mail está pendente.";
    if (email.some((r) => r.status === "failed"))
      return "Mensagem registrada, mas houve falha no envio de e-mail.";
    const skipped = email.filter((r) => r.status === "skipped");
    if (skipped.length) {
      const reasons = skipped.map((r) => r.reason || "").join(" ");
      return reasons.includes("Consentimento")
        ? "Mensagem registrada, mas o e-mail não foi enviado a todos: o convidado não autorizou esse canal."
        : "Mensagem registrada, mas o serviço de e-mail ainda não está configurado.";
    }
    if (email.every((r) => r.status === "sent"))
      return "Mensagem registrada. E-mail enviado.";
    return "Mensagem registrada. O processamento do e-mail está pendente.";
  }
  if (channels.includes("IN_APP")) {
    const inbox = result.results.filter((r) => r.channel === "IN_APP");
    if (inbox.length && inbox.every((r) => r.status === "sent"))
      return "Mensagem enviada no aplicativo.";
    return "Mensagem registrada. A entrega no aplicativo está pendente ou não foi autorizada.";
  }
  return "Mensagem registrada. Consulte o resultado dos canais externos.";
}
export async function dispatchMessage(channels: string[], message: string) {
  if (!validMessageId(message))
    throw new AppError("Não foi possível identificar a mensagem para envio.");
  if (!supabase)
    throw new AppError(
      "Mensagem registrada, mas o serviço de envio está indisponível.",
    );
  try {
    const { data, error } = await supabase.functions.invoke(
      "dispatch-notifications",
      {
        body: {
          event_id: eventId,
          message_id: message,
        },
      },
    );
    if (error || !Array.isArray(data?.results))
      return "Mensagem registrada, mas o serviço de envio está indisponível ou ainda não foi publicado.";
    return messageDeliverySummary(channels, data as DispatchResult);
  } catch {
    return "Mensagem registrada, mas não foi possível confirmar o processamento dos envios. Tente novamente pelo histórico.";
  }
}
export async function sendInvitations(
  request: string,
  guest?: string,
  supersedes?: string,
): Promise<InvitationSendResult> {
  if (!supabase)
    throw new AppError("O serviço de envio de convites está indisponível.");
  const { data, error } = await supabase.functions.invoke("send-invitations", {
    body: {
      event_id: eventId,
      request_id: request,
      ...(guest ? { guest_id: guest } : {}),
      ...(supersedes ? { supersedes_request_id: supersedes } : {}),
    },
  });
  if (error)
    throw new AppError(
      "Não foi possível confirmar o envio. Tente novamente; a mesma operação será retomada sem duplicar e-mails.",
    );
  if (
    !Array.isArray(data?.results) ||
    ![data.pending, data.sent, data.skipped, data.failed].every(
      (n) => Number.isInteger(n) && n >= 0,
    )
  )
    throw new AppError(
      "Não foi possível confirmar o resultado do envio. Tente novamente com a mesma operação.",
    );
  let message: string;
  if (data.pending) {
    const reasons = data.results
      .filter((r: { status: string }) => r.status === "pending")
      .map((r: { reason?: string }) => r.reason);
    message = reasons.includes("payload_changed")
      ? "Os dados do convite mudaram desde a tentativa anterior. O resultado do envio anterior precisa ser confirmado antes de reenviar."
      : reasons.includes("expired")
        ? "O resultado deste envio não pôde ser confirmado. Verifique o histórico antes de iniciar um novo envio."
        : reasons.every((r: unknown) => r === "processing")
          ? "O envio ainda está sendo processado."
          : "Não foi possível confirmar o resultado do envio. O sistema manterá esta operação para verificação sem reenviar um convite duplicado.";
  } else if (guest && data.results[0]?.reason)
    message = `Convite não enviado: ${data.results[0].reason}.`;
  else
    message = `${data.sent} convite(s) confirmado(s), ${data.skipped} não enviado(s), ${data.failed} falha(s).`;
  return {
    message,
    complete: data.pending === 0,
    pending: data.pending,
    sent: data.sent,
    skipped: data.skipped,
    failed: data.failed,
  };
}

export const weddingPartyState = () =>
  rpc<import("../features/weddingParty/types").PartyState>(
    "wedding_party_state",
    { p_event: eventId },
  );
export const weddingPartyAdminGet = (guest: string) =>
  rpc<import("../features/weddingParty/types").Promotion | null>(
    "wedding_party_admin_get",
    { p_event: eventId, p_guest: guest },
  );
export const weddingPartyAdminSet = (
  guest: string,
  role: import("../features/weddingParty/types").PartyRole | null,
  cycle: string | null,
) =>
  rpc<import("../features/weddingParty/types").Promotion | null>(
    "wedding_party_admin_set",
    { p_event: eventId, p_guest: guest, p_role: role, p_expected_cycle: cycle },
  );
export const weddingPartyRespond = (
  cycle: string,
  action: "ACCEPT" | "COMPLETE",
) =>
  rpc<import("../features/weddingParty/types").PartyState>(
    "wedding_party_respond",
    { p_event: eventId, p_cycle: cycle, p_action: action },
  );

export const weddingPartyAdminSave = (
  guest: string,
  role: import("../features/weddingParty/types").PartyRole,
  cycle: string | null,
  message: string,
  expectedMessage: string | null,
) =>
  rpc<import("../features/weddingParty/types").Promotion>(
    "wedding_party_admin_save",
    {
      p_event: eventId,
      p_guest: guest,
      p_role: role,
      p_expected_cycle: cycle,
      p_message: message,
      p_expected_message: expectedMessage,
    },
  );

export const weddingPartyAdminSaveDetails = (
  guest: string,
  role: import("../features/weddingParty/types").PartyRole,
  cycle: string | null,
  message: string,
  expectedMessage: string | null,
  displayName: string,
  expectedDisplayName: string | null,
) =>
  rpc<import("../features/weddingParty/types").Promotion>(
    "wedding_party_admin_save_details",
    {
      p_event: eventId,
      p_guest: guest,
      p_role: role,
      p_expected_cycle: cycle,
      p_message: message,
      p_expected_message: expectedMessage,
      p_display_name: displayName,
      p_expected_display_name: expectedDisplayName,
    },
  );

export const weddingPartyAdminSaveContent = (
  guest: string,
  role: import("../features/weddingParty/types").PartyRole,
  cycle: string | null,
  message: string,
  expectedMessage: string | null,
  displayName: string,
  expectedDisplayName: string | null,
  note: string,
  expectedNote: string | null,
) =>
  rpc<import("../features/weddingParty/types").Promotion>(
    "wedding_party_admin_save_content",
    {
      p_event: eventId,
      p_guest: guest,
      p_role: role,
      p_expected_cycle: cycle,
      p_message: message,
      p_expected_message: expectedMessage,
      p_display_name: displayName,
      p_expected_display_name: expectedDisplayName,
      p_note: note,
      p_expected_note: expectedNote,
    },
  );

export function notificationFeed(before?: string, id?: string) {
  return rpc<import("../types/domain").NotificationPublication[]>(
    "notification_feed",
    { p_event: eventId, p_before: before || null, p_id: id || null },
  );
}
export function notificationPreferences(
  action: string,
  payload: Record<string, unknown>,
) {
  return rpc("notification_preferences", {
    p_event: eventId,
    p_action: action,
    p_payload: payload,
  });
}

// Separate module data: never added to guest snapshots or offline mutation queues.
export const planningAction = (
  kind: string,
  id: string,
  version: number | null,
  values: Record<string, unknown>,
  request: string,
) =>
  rpc<{ id: string; version: number }>("planning_action", {
    p_event: eventId,
    p_kind: kind,
    p_id: id,
    p_version: version,
    p_values: values,
    p_request: request,
  });
export const simplePlanningSnapshot = () =>
  rpc<import("../features/planning/simpleDomain").SimpleData>(
    "planning_simple_snapshot",
    { p_event: eventId },
  );
export const simplePlanningAction = (
  kind: string,
  id: string,
  version: number | null,
  values: Record<string, unknown>,
  request: string,
) =>
  rpc<{ id: string; version: number }>("planning_simple_action", {
    p_event: eventId,
    p_kind: kind,
    p_id: id,
    p_version: version,
    p_values: values,
    p_request: request,
  });

// Online-only read projection. No contacts, PINs, links or offline persistence.
export const guestListExport = () =>
  rpc<import("../features/guests/guestExport").GuestExportData>(
    "guest_list_export",
    { p_event: eventId },
  );

export const guestActivityHistory = async (
  cursor: import("../features/activity/domain").ActivityCursor | null = null,
) =>
  parseActivityPage(
    await rpc<unknown>("guest_activity_history", {
      p_event: eventId,
      p_before: cursor?.at || null,
      p_cursor: cursor?.id || null,
    }),
  );
export const recordGuestActivity = (kind: string, request: string) =>
  rpc("record_guest_activity", {
    p_event: eventId,
    p_kind: kind,
    p_request: request,
  });

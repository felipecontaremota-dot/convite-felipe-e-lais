import { useState } from "react";
import { Text } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { AdminModal } from "../../components/AdminModal";
import {
  Button,
  Card,
  Field,
  Toggle,
  styles,
  useFeedback,
} from "../../components/ui";
import { useApp } from "../../lib/AppProvider";
import { supabase, eventId } from "../../lib/supabase";
import {
  thanksSubject,
  thanksBody,
  thanksContentError,
} from "../../../supabase/functions/_shared/checkin-thanks-content";
import { ReminderPreview } from "./ReminderPreview";
type Result = {
  id: string;
  name: string;
  email: string | null;
  checkin_at: string;
  requested_at: string;
  processed_at: string;
  status: string;
  attempts: number;
  reason: string | null;
  cancelled: boolean;
  accepted_at: string | null;
  provider_id: string | null;
};
interface Configuration {
  version: number;
  enabled: boolean;
  subject: string;
  body: string;
  image_url: string;
  worker_ready: boolean;
  checkins: number;
  queue_errors: number;
  counts: Record<string, number>;
  results: Result[];
}
async function config(action = "READ", payload: Record<string, unknown> = {}) {
  if (!supabase) throw Error("Configuração indisponível.");
  const r = await supabase.rpc("checkin_thanks_admin", {
    p_event: eventId,
    p_action: action,
    p_payload: payload,
  });
  if (r.error)
    throw Error(
      r.error.message.includes("changed")
        ? "A configuração mudou. Atualize e tente novamente."
        : "Não foi possível carregar ou salvar o agradecimento.",
    );
  if (
    !r.data ||
    !Number.isInteger(r.data.version) ||
    !Array.isArray(r.data.results)
  )
    throw Error("Configuração do agradecimento indisponível.");
  return r.data as Configuration;
}
async function operation(action: string, extra: Record<string, unknown> = {}) {
  if (!supabase) throw Error("Configuração indisponível.");
  const r = await supabase.functions.invoke("dispatch-notifications", {
    body: { event_id: eventId, checkin_thanks: action, ...extra },
  });
  if (r.error)
    throw Error(
      "Não foi possível concluir a operação do agradecimento. Verifique a infraestrutura e tente novamente.",
    );
  return r.data;
}
export const thanksStatus = (r: Result) =>
  r.accepted_at
    ? "Aceito pelo Resend"
    : r.cancelled
      ? "Cancelado"
      : {
          pending: "Pendente",
          processing: "Em processamento",
          sent: "Aceito pelo Resend",
          failed:
            r.attempts >= 6 ? "Falha definitiva" : "Aguardando nova tentativa",
          skipped: "Não enviado",
          uncertain: "Resultado indeterminado — não reenviar",
        }[r.status] || r.status;
const date = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })
    : "—";
export function CheckinThanks() {
  const app = useApp();
  const allowed = app.data?.role === "ADMIN" && !app.isDemo;
  const q = useQuery({
    queryKey: ["checkin-thanks", app.scope],
    queryFn: () => config(),
    enabled: allowed,
    refetchInterval: 15000,
    retry: 1,
  });
  const infra = useQuery({
    queryKey: ["checkin-thanks-infra", app.scope],
    queryFn: () => operation("STATUS"),
    enabled: allowed && !!q.data,
    refetchInterval: 60000,
    retry: 1,
  });
  if (app.data?.role !== "ADMIN") return null;
  return (
    <Editor
      key={q.data?.version || "loading"}
      c={q.data}
      providerReady={infra.data?.provider_ready}
      isError={q.isError}
      retry={() => void q.refetch()}
    />
  );
}
function Editor({
  c,
  providerReady,
  isError,
  retry,
}: {
  c: Configuration | undefined;
  providerReady: boolean | undefined;
  isError: boolean;
  retry: () => void;
}) {
  const app = useApp(),
    feedback = useFeedback(),
    client = useQueryClient();
  const [enabled, setEnabled] = useState(c?.enabled || false),
    [subject, setSubject] = useState(c?.subject || thanksSubject),
    [body, setBody] = useState(c?.body || thanksBody),
    [image, setImage] = useState(c?.image_url || ""),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState<{ html: string; text: string } | null>(
      null,
    ),
    [email, setEmail] = useState(""),
    [name, setName] = useState("Convidado de teste"),
    [history, setHistory] = useState(false);
  const error = thanksContentError(subject, body);
  const dirty =
    !!c &&
    (enabled !== c.enabled ||
      subject !== c.subject ||
      body !== c.body ||
      image !== c.image_url);
  const run = async (work: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    try {
      await feedback.run(work);
      await client.invalidateQueries({
        queryKey: ["checkin-thanks", app.scope],
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <Text style={styles.heading}>Agradecimento pela presença</Text>
      <Text style={styles.small}>
        E-mail individual após o check-in no casamento. RSVP não dispara o
        agradecimento. Não gera Push nem modal. A ativação vale apenas para
        novos check-ins.
      </Text>
      <Text style={styles.small}>
        Worker:{" "}
        {c?.worker_ready ? "configurado" : "indisponível ou em verificação"} ·
        Resend:{" "}
        {providerReady === true
          ? "configurado"
          : providerReady === false
            ? "não configurado"
            : "em verificação"}
        . A aceitação pelo provedor não comprova a entrega na caixa de entrada.
      </Text>
      {isError ? (
        <>
          <Text style={styles.small}>
            A configuração não pôde ser carregada.
          </Text>
          <Button title="Carregar agradecimento novamente" onPress={retry} />
        </>
      ) : null}
      <Toggle
        label="Envio automático de agradecimento"
        value={enabled}
        onChange={setEnabled}
      />
      <Field
        label="Assunto do agradecimento"
        value={subject}
        onChangeText={setSubject}
      />
      <Field
        label="Mensagem de agradecimento"
        value={body}
        onChangeText={setBody}
        multiline
      />
      <Text style={styles.small}>
        Use {"{{nome}}"} para o primeiro nome. A mensagem aprovada está
        preenchida inicialmente. Alterações valem apenas para solicitações
        futuras.
      </Text>
      <Field
        label="Imagem de cabeçalho do agradecimento (opcional)"
        value={image}
        onChangeText={setImage}
      />
      <Text style={styles.small}>
        URL pública no bucket convites-assets deste projeto. Sem imagem
        disponível, o e-mail funciona normalmente, sem espaço vazio.
      </Text>
      {error ? <Text style={styles.small}>{error}</Text> : null}
      <Button
        title="Salvar agradecimento"
        disabled={!c || busy || !!error || app.isDemo}
        onPress={() =>
          void run(async () => {
            await config("SAVE", {
              version: c!.version,
              enabled,
              subject,
              body,
              image_url: image.trim(),
            });
            return "Agradecimento salvo.";
          })
        }
      />
      {dirty ? (
        <Text style={styles.small}>
          Salve as alterações antes de pré-visualizar ou enviar um teste.
        </Text>
      ) : null}
      <Button
        title="Pré-visualizar agradecimento"
        secondary
        disabled={!c || busy || dirty}
        onPress={() =>
          void run(async () => {
            setPreview(await operation("PREVIEW", { name }));
            return "Pré-visualização pronta.";
          })
        }
      />
      <Field
        label="Nome fictício para teste do agradecimento"
        value={name}
        onChangeText={setName}
      />
      <Field
        label="E-mail para teste do agradecimento"
        value={email}
        onChangeText={setEmail}
      />
      <Text style={styles.small}>
        O teste funciona com o automático desativado e não registra presença nem
        consome o envio de um convidado.
      </Text>
      <Button
        title="Enviar teste de agradecimento"
        secondary
        disabled={
          !c ||
          busy ||
          dirty ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
        }
        onPress={() =>
          void run(async () => {
            const r = await operation("TEST", {
              email: email.trim(),
              name,
              request_id: randomUUID(),
            });
            if (r.status === "accepted")
              return "Teste aceito pelo Resend. Confira a caixa de entrada.";
            throw Error(
              (
                {
                  not_configured: "Provider de e-mail não configurado.",
                  already_requested: "Este teste já foi solicitado.",
                  failed: "O provedor rejeitou o teste.",
                  uncertain:
                    "Resultado indeterminado. Confira o Resend antes de solicitar outro teste.",
                } as Record<string, string>
              )[r.status] || "Não foi possível confirmar o envio do teste.",
            );
          })
        }
      />
      <Text style={styles.small}>
        Check-ins: {c?.checkins || 0} · Pendentes: {c?.counts.pending || 0} ·
        Processando: {c?.counts.processing || 0} · Aceitos:{" "}
        {c?.counts.sent || 0} · Falhas: {c?.counts.failed || 0} · Não enviados:{" "}
        {c?.counts.skipped || 0} · Cancelados:{" "}
        {c?.results.filter((r) => r.cancelled && !r.accepted_at).length || 0} ·
        Sem e-mail válido:{" "}
        {c?.results.filter(
          (r) =>
            r.reason === "E-mail não cadastrado" ||
            r.reason === "E-mail inválido",
        ).length || 0}{" "}
        · Indeterminados: {c?.counts.uncertain || 0}
      </Text>
      {c?.queue_errors ? (
        <Text style={styles.small}>
          Incidentes de criação de fila: {c.queue_errors}. Consulte a auditoria
          antes de qualquer ação manual.
        </Text>
      ) : null}
      <Button
        title={
          history
            ? "Ocultar resultados do agradecimento"
            : "Ver resultados do agradecimento"
        }
        secondary
        onPress={() => setHistory(!history)}
      />
      {history
        ? c?.results.map((r) => (
            <Card key={r.id}>
              <Text style={styles.heading}>{r.name}</Text>
              <Text style={styles.text}>{thanksStatus(r)}</Text>
              <Text style={styles.small}>
                {r.email || "Sem e-mail"} · Tentativas: {r.attempts}
              </Text>
              <Text style={styles.small}>
                Check-in: {date(r.checkin_at)} · Solicitação:{" "}
                {date(r.requested_at)} · Processamento: {date(r.processed_at)}
              </Text>
              {r.reason ? <Text style={styles.small}>{r.reason}</Text> : null}
              {r.provider_id ? (
                <Text style={styles.small}>Resend: {r.provider_id}</Text>
              ) : null}
            </Card>
          ))
        : null}
      {feedback.node}
      {preview ? (
        <AdminModal
          title="Pré-visualização do agradecimento"
          onClose={() => setPreview(null)}
          premium
        >
          <ReminderPreview
            {...preview}
            title="E-mail de agradecimento pela presença"
          />
        </AdminModal>
      ) : null}
    </Card>
  );
}

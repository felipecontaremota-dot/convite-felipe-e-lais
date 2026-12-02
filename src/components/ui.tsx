import { useAfter } from "../features/after/AfterProvider";
import { HomeProposalVideo, type ProposalSlots } from "./HomeProposalVideo";
import { CompactCountdown } from "./WeddingCountdown";
import { WEDDING_START } from "../features/countdown/domain";
import { InstallAppButton } from "./InstallAppButton";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  StyleSheet,
  type TextInputProps,
} from "react-native";
import { router, usePathname, useIsFocused } from "expo-router";
import { theme } from "../theme/tokens";
import { useApp } from "../lib/AppProvider";
import { canAccess } from "../utils/security";
import { Confirmation } from "./adminUi";
import { useMessageCenter } from "../features/messages/MessageCenterContext";
import { UnreadBadge } from "./UnreadBadge";
import { unreadMessages } from "../features/messages/conversations";
import { mutationAction } from "../storage/syncLabels";
import { friendlyError } from "../lib/errors";
export const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: theme.colors.paper },
  content: {
    width: "100%",
    maxWidth: 1120,
    alignSelf: "center",
    padding: 24,
    gap: 20,
    paddingBottom: 60,
  },
  card: {
    backgroundColor: theme.colors.card,
    borderColor: theme.colors.line,
    borderWidth: 1,
    borderRadius: 18,
    padding: 22,
    gap: 12,
  },
  title: { fontFamily: "Georgia", fontSize: 36, color: theme.colors.ink },
  heading: { fontSize: 23, color: theme.colors.ink, fontWeight: "600" },
  text: { fontSize: 16, lineHeight: 25, color: theme.colors.muted },
  small: { fontSize: 13, lineHeight: 20, color: theme.colors.muted },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    alignItems: "center",
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    borderRadius: 10,
    padding: 12,
    fontSize: 16,
    color: theme.colors.ink,
    backgroundColor: theme.colors.card,
    width: "100%",
  },
  button: {
    minHeight: 48,
    paddingHorizontal: 18,
    paddingVertical: 13,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: theme.colors.primary,
  },
  nav: {
    padding: 12,
    minHeight: 48,
    borderRadius: 10,
    borderColor: theme.colors.line,
    borderWidth: 1,
  },
  selected: {
    backgroundColor: theme.colors.wash,
    borderColor: theme.colors.secondary,
  },
  selectedText: { color: theme.colors.ink, fontWeight: "700" },
  notice: {
    color: theme.colors.ink,
    backgroundColor: theme.colors.wash,
    padding: 14,
    borderRadius: 10,
  },
  error: { color: theme.colors.error, fontSize: 15 },
  badge: {
    color: theme.colors.secondary,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 1,
  },
});
export function Button({
  title,
  onPress,
  disabled = false,
  secondary = false,
}: {
  title: string;
  onPress: () => void | Promise<unknown>;
  disabled?: boolean;
  secondary?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || busy, busy }}
      aria-disabled={disabled || busy}
      aria-busy={busy}
      disabled={disabled || busy}
      {...(Platform.OS === "web"
        ? { dataSet: { themeButton: secondary ? "secondary" : "primary" } }
        : {})}
      onPress={async () => {
        setBusy(true);
        try {
          await onPress();
        } finally {
          setBusy(false);
        }
      }}
      style={({ pressed }) => [
        styles.button,
        secondary && { backgroundColor: theme.colors.wash },
        disabled && { backgroundColor: theme.colors.disabled },
        pressed &&
          !disabled && {
            backgroundColor: secondary
              ? theme.colors.line
              : theme.colors.primaryActive,
          },
      ]}
    >
      {busy ? (
        <ActivityIndicator
          color={secondary ? theme.colors.secondary : theme.colors.card}
        />
      ) : (
        <Text
          style={{
            fontSize: 15,
            color: disabled
              ? theme.colors.disabledText
              : secondary
                ? theme.colors.secondary
                : theme.colors.card,
            fontWeight: "600",
          }}
        >
          {title}
        </Text>
      )}
    </Pressable>
  );
}
export function Field({
  label,
  hideLabel = false,
  ...props
}: TextInputProps & { label: string; hideLabel?: boolean }) {
  return (
    <View style={{ gap: 6 }}>
      {!hideLabel ? <Text style={styles.small}>{label}</Text> : null}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={theme.colors.muted}
        style={[
          styles.input,
          props.multiline && { minHeight: 90, textAlignVertical: "top" },
        ]}
        {...props}
      />
    </View>
  );
}
export function Choice<T extends string>({
  value,
  options,
  onChange,
  stacked = false,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  stacked?: boolean;
}) {
  return (
    <View style={stacked ? { gap: 12 } : styles.row}>
      {options.map((option) => (
        <Pressable
          key={option.value}
          accessibilityRole="radio"
          accessibilityLabel={option.label}
          accessibilityState={{ checked: value === option.value }}
          aria-checked={value === option.value}
          onPress={() => onChange(option.value)}
          style={[
            styles.nav,
            stacked && { width: "100%", maxWidth: "100%" },
            value === option.value && styles.selected,
          ]}
        >
          <Text
            style={[styles.text, value === option.value && styles.selectedText]}
          >
            {option.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
export function Toggle({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      onPress={() => onChange(!value)}
      style={[styles.nav, styles.row]}
    >
      <Text style={styles.text}>
        {value ? "☑" : "☐"} {label}
      </Text>
    </Pressable>
  );
}
export function Card({ children }: { children: React.ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}
export function Empty({ text = "Nada por aqui ainda." }: { text?: string }) {
  return <Text style={styles.text}>{text}</Text>;
}
export function useFeedback() {
  const [message, setMessage] = useState(""),
    [error, setError] = useState("");
  return {
    message,
    error,
    clear: () => {
      setMessage("");
      setError("");
    },
    run: async (fn: () => Promise<unknown>) => {
      setMessage("");
      setError("");
      try {
        const result = await fn();
        setMessage(typeof result === "string" ? result : "Alteração salva.");
      } catch (e) {
        setError(friendlyError(e));
      }
    },
    node: (
      <>
        {message ? (
          <Text accessibilityLiveRegion="polite" style={styles.notice}>
            {message}
          </Text>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </>
    ),
  };
}
const nav = {
  guest: [
    ["Início", "/inicio"],
    ["Presença", "/presenca"],
    ["Convites", "/ingressos"],
    ["Presentes", "/presentes"],
    ["Local", "/como-chegar"],
    ...(Platform.OS === "web" ? [] : [["Mensagens", "/mensagens"]]),
    ["Informações", "/informacoes"],
    ["Perfil", "/perfil"],
  ],
  admin: [
    ["Painel", "/painel"],
    ["Famílias", "/familias"],
    ["Convidados", "/convidados"],
    ["Padrinhos", "/padrinhos"],
    ["Presentes", "/gestao-presentes"],
    ["Mensagens", "/gestao-mensagens"],
    ["Notificações", "/notificacoes"],
    ["Planejamento do Casamento", "/planejamento"],
    ["Dia do evento", "/dia-do-evento"],
    ["Local", "/configuracao"],
    ["Minha conta", "/conta"],
  ],
  ceremonial: [
    ["Início", "/inicio"],
    ["Informações", "/informacoes"],
    ["Local", "/como-chegar"],
    ["Padrinhos", "/padrinhos"],
    ["Observações", "/observacoes"],
    ["Lista de convidados", "/dia-do-evento"],
  ],
};
export function Screen({
  afterLogout,
  title,
  titleAccessory,
  videoSlots,
  videoPosition,
  section,
  children,
}: {
  title: string;
  afterLogout?: React.ReactNode;
  titleAccessory?: React.ReactNode;
  videoSlots?: ProposalSlots;
  videoPosition?: "header";
  section?: "guest" | "admin" | "ceremonial";
  children: React.ReactNode;
}) {
  const app = useApp();
  const after = useAfter();
  const pathname = usePathname();
  const focused = useIsFocused();
  const messageCenter = useMessageCenter();
  const feedback = useFeedback();
  const [discardFailed, setDiscardFailed] = useState<string | null>(null);
  const visiblePending = app.pending.filter(
    (p) =>
      !app.online ||
      !app.transientMutations.includes(p.mutationId) ||
      !!p.lastError,
  );
  const failed = visiblePending.find((p) => p.lastError);
  const [discard, setDiscard] = useState(false);
  const guard = section && !canAccess(app.data?.role || null, section);
  const render = (slots: ProposalSlots) => (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.row}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexGrow: 1,
            flexShrink: 1,
          }}
        >
          <Text style={styles.title}>
            Felipe <Text style={{ color: theme.colors.ink }}>&</Text> Laís
          </Text>
          {slots.headerAccessory || slots.titleAccessory}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          {focused &&
          (section === "admin" ||
            (section === "guest" && pathname !== "/inicio")) ? (
            <CompactCountdown
              startsAt={app.data?.event.starts_at || WEDDING_START}
            />
          ) : null}
          <Text style={styles.badge}>15 · 12 · 2026</Text>
        </View>
      </View>
      {!videoSlots || videoPosition === "header" ? slots.video : null}
      {app.isDemo ? (
        <Text style={styles.notice}>
          DEMONSTRAÇÃO LOCAL · Dados fictícios. Nenhum envio externo.
        </Text>
      ) : null}
      {section && !guard ? (
        <View style={styles.row}>
          {nav[section]
            .flatMap((item) => [
              item,
              ...(((section === "guest" && item[1] === "/como-chegar") ||
                (section === "admin" && item[1] === "/configuracao")) &&
              (section === "admin" || after.content)
                ? [[after.content?.name || "Airbnb", "/after"]]
                : []),
            ])
            .map(([label, path]) => (
              <Pressable
                key={path}
                {...(Platform.OS === "web"
                  ? { dataSet: { themeNav: "true" } }
                  : {})}
                accessibilityRole={
                  Platform.OS === "web" &&
                  section === "admin" &&
                  path === "/gestao-mensagens"
                    ? "button"
                    : "link"
                }
                aria-haspopup={
                  Platform.OS === "web" &&
                  section === "admin" &&
                  path === "/gestao-mensagens"
                    ? "dialog"
                    : undefined
                }
                aria-expanded={
                  Platform.OS === "web" &&
                  section === "admin" &&
                  path === "/gestao-mensagens"
                    ? messageCenter.open
                    : undefined
                }
                accessibilityLabel={
                  section === "admin" &&
                  path === "/gestao-mensagens" &&
                  unreadMessages(app.data) > 0
                    ? `Mensagens, ${unreadMessages(app.data)} não lidas.`
                    : undefined
                }
                accessibilityState={{ selected: pathname === path }}
                aria-current={pathname === path ? "page" : undefined}
                onPress={() => {
                  if (
                    Platform.OS === "web" &&
                    section === "admin" &&
                    path === "/gestao-mensagens"
                  )
                    messageCenter.show();
                  else router.push(path as never);
                }}
                style={[
                  styles.nav,
                  path === "/after" && { maxWidth: "100%" },
                  section === "ceremonial" &&
                    path === "/dia-do-evento" && {
                      borderColor: theme.colors.primary,
                      backgroundColor: theme.colors.wash,
                    },
                  pathname === path && styles.selected,
                ]}
              >
                <Text
                  style={[
                    styles.small,
                    { color: theme.colors.secondary },
                    pathname === path && styles.selectedText,
                  ]}
                >
                  {label}
                </Text>
                {section === "admin" && path === "/gestao-mensagens" ? (
                  <UnreadBadge count={unreadMessages(app.data)} />
                ) : null}
              </Pressable>
            ))}
          {section === "guest" || section === "ceremonial" ? (
            <InstallAppButton navStyle={styles.nav} textStyle={styles.small} />
          ) : null}
        </View>
      ) : null}
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
        {titleAccessory}
      </Text>
      {!app.online ? (
        <Text style={styles.notice}>
          Sem conexão · exibindo os últimos dados salvos neste dispositivo.
        </Text>
      ) : null}
      {visiblePending.length ? (
        <Card>
          <Text style={styles.text}>
            {visiblePending.length}{" "}
            {visiblePending.length === 1
              ? "alteração aguardando sincronização"
              : "alterações aguardando sincronização"}
          </Text>
          {failed ? (
            <>
              <Text style={styles.error}>{mutationAction(failed.type)}</Text>
              <Text style={styles.small}>Tentativas: {failed.attempts}</Text>
              <Text style={styles.error}>{failed.lastError}</Text>
              <Button
                secondary
                title="Descartar alteração com erro"
                onPress={() => setDiscardFailed(failed.mutationId)}
              />
            </>
          ) : null}
          <Button
            title="Sincronizar agora"
            disabled={!app.online}
            onPress={() => feedback.run(app.syncNow)}
          />
        </Card>
      ) : null}
      {discardFailed ? (
        <Confirmation
          confirmLabel="Descartar"
          text="Descartar esta alteração com erro? Ela será removida somente deste dispositivo e não será reenviada. As demais alterações serão preservadas."
          onCancel={() => setDiscardFailed(null)}
          onConfirm={async () => {
            await app.discardFailed(discardFailed);
            setDiscardFailed(null);
          }}
        />
      ) : null}
      {app.loading && section ? (
        <ActivityIndicator
          color={theme.colors.primary}
          accessibilityLabel="Carregando convite"
        />
      ) : null}
      {guard && !app.loading ? (
        <Card>
          <Text style={styles.text}>
            Acesso restrito. Abra seu convite ou entre com sua conta autorizada.
          </Text>
          <Button
            title="Voltar ao início"
            onPress={() => router.replace("/")}
          />
        </Card>
      ) : null}
      {app.error && section ? (
        <Card>
          <Text accessibilityRole="alert" style={styles.error}>
            Não foi possível atualizar os dados.
          </Text>
          <Button
            title="Tentar novamente"
            onPress={() => feedback.run(app.refresh)}
          />
        </Card>
      ) : null}
      {!guard ? children : null}
      {feedback.node}
      {section && !guard ? (
        <>
          {visiblePending.length ? (
            <Toggle
              label="Descartar alterações locais não sincronizadas ao sair"
              value={discard}
              onChange={setDiscard}
            />
          ) : null}
          <Button
            disabled={app.pending.length > 0 && !discard}
            secondary
            title="Sair deste dispositivo"
            onPress={() =>
              feedback.run(async () => {
                await app.logout();
                router.replace("/");
                return "Sessão encerrada.";
              })
            }
          />
        </>
      ) : null}
      {!guard ? afterLogout : null}
      <Text style={styles.small}>
        Com carinho, Felipe & Laís · Seus dados são usados para organizar o
        casamento.
      </Text>
    </ScrollView>
  );
  return videoSlots ? (
    render(videoSlots)
  ) : (
    <HomeProposalVideo active={focused} manual>
      {render}
    </HomeProposalVideo>
  );
}

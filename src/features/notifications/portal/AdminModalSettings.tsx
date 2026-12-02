import { createContext, useContext, useState, type ReactNode } from "react";
import { Text } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../../lib/AppProvider";
import { Toggle, styles, useFeedback } from "../../../components/ui";
import { modalSettings, saveModalSetting } from "./api";
import type { ModalSetting, SourceKind } from "./domain";
const Context = createContext<{
  rows: ModalSetting[];
  ready: boolean;
  refresh: () => Promise<unknown>;
} | null>(null);
export function ReminderSettingsProvider({
  children,
}: {
  children: ReactNode;
}) {
  const app = useApp();
  const enabled = app.data?.role === "ADMIN" && app.online && !app.isDemo;
  const query = useQuery({
    queryKey: ["portal-reminder-settings", app.scope],
    queryFn: ({ signal }) => modalSettings(signal),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
  });
  return (
    <Context.Provider
      value={{
        rows: query.data || [],
        ready: !!enabled && !query.isError && !query.isPending,
        refresh: query.refetch,
      }}
    >
      {query.isError && enabled ? (
        <Text style={styles.small}>
          Não foi possível carregar a configuração de exibição dos lembretes. Os
          envios existentes permanecem disponíveis.
        </Text>
      ) : null}
      {children}
    </Context.Provider>
  );
}
export function PortalReminderToggle({
  kind,
  id,
}: {
  kind: SourceKind;
  id: string;
}) {
  const context = useContext(Context),
    app = useApp(),
    feedback = useFeedback();
  const [busy, setBusy] = useState(false);
  if (!context || app.isDemo) return null;
  const row = context.rows.find((r) => r.kind === kind && r.id === id),
    enabled = row?.enabled ?? true;
  return (
    <>
      <Toggle
        label="Exibir lembrete no convite digital"
        value={enabled}
        disabled={busy || !context.ready || !app.online}
        onChange={(value) => {
          if (busy || !context.ready) return;
          setBusy(true);
          void feedback.run(async () => {
            try {
              await saveModalSetting(kind, id, row?.version ?? 0, value);
              await context.refresh();
              return "Exibição do lembrete atualizada.";
            } finally {
              setBusy(false);
            }
          });
        }}
      />
      {feedback.node}
    </>
  );
}

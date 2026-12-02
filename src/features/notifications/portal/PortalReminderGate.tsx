import { useEffect, useRef, useState } from "react";
import { Platform, Text } from "react-native";
import { usePathname } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../../lib/AppProvider";
import { GuestModal } from "../../../components/GuestModal";
import { Button, styles } from "../../../components/ui";
import { useFxToast } from "../../../components/FxToastProvider";
import { useOtherModal } from "../../../components/modalPresence";
import { useParty } from "../../weddingParty/PartyProvider";
import { profileConfirmationPending } from "../../guests/profileConfirmation";
import { pendingReminders, presentReminder } from "./api";
import { ReminderBody } from "./ReminderBody";
import { publicationCaption } from "../publication";
import type { PortalReminder } from "./domain";
function useVideoBusy(path: string) {
  const [busy, setBusy] = useState(Platform.OS === "web");
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const check = () =>
      setBusy(
        !!document.querySelector(
          '.proposal-space[data-phase="waiting"],.proposal-space[data-phase="open"],.proposal-space[data-phase="closing"]',
        ),
      );
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-phase"],
    });
    return () => observer.disconnect();
  }, [path]);
  return busy;
}
function ReminderDialog({
  item,
  guest,
  position,
  total,
  onDismiss,
  onUnavailable,
}: {
  item: PortalReminder;
  guest: string;
  position: number;
  total: number;
  onDismiss: () => void;
  onUnavailable: () => void;
}) {
  const presented = useRef(false);
  return (
    <GuestModal
      reminder
      title={item.title}
      closeOnOutside={false}
      onShow={() => {
        if (presented.current) return;
        presented.current = true;
        void presentReminder(guest, item.id).catch(onUnavailable);
      }}
      onClose={onDismiss}
      footer={(close) => <Button title="Fechar lembrete" onPress={close} />}
    >
      <>
        {total > 1 ? (
          <Text style={styles.small} accessibilityLiveRegion="polite">
            {position} de {total} lembretes
          </Text>
        ) : null}
        <Text style={styles.small}>
          {publicationCaption(item.published_at)}
        </Text>
        <ReminderBody content={item.content} />
      </>
    </GuestModal>
  );
}
export function PortalReminderGate() {
  const app = useApp(),
    party = useParty(),
    path = usePathname(),
    client = useQueryClient(),
    toast = useFxToast(),
    otherModal = useOtherModal(),
    videoBusy = useVideoBusy(path);
  const guest = app.data?.profile_confirmation?.guest_id;
  const identity = app.scope + ":" + (guest || "");
  const [local, setLocal] = useState({
    identity,
    suppressed: [] as string[],
    closed: 0,
  });
  if (local.identity !== identity)
    setLocal({ identity, suppressed: [], closed: 0 });
  const same = local.identity === identity;
  const authenticated =
    !!guest &&
    !!app.data?.profile_confirmation?.confirmed_at &&
    !app.loading &&
    app.data?.role === "GUEST" &&
    !profileConfirmationPending(app.data) &&
    !app.isDemo;
  const enabled = authenticated && app.online && app.pending.length === 0;
  const query = useQuery({
    queryKey: ["portal-reminder-pending", app.scope, guest || null],
    queryFn: ({ signal }) => pendingReminders(guest!, signal),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: () =>
      Platform.OS === "web" && document.hidden ? false : 30000,
  });
  const refetch = query.refetch;
  useEffect(() => {
    if (!enabled) {
      void client.cancelQueries({ queryKey: ["portal-reminder-pending"] });
      client.removeQueries({ queryKey: ["portal-reminder-pending"] });
    }
  }, [enabled, client]);
  useEffect(() => {
    if (!enabled || Platform.OS !== "web") return;
    const focus = () => {
      if (!document.hidden) void refetch();
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [enabled, refetch]);
  if (
    same &&
    local.closed &&
    enabled &&
    !query.isError &&
    !query.isFetching &&
    query.data?.total === 0
  )
    setLocal({ identity, suppressed: [], closed: 0 });
  const data = enabled && !query.isError ? query.data : null;
  const suppressed = same ? local.suppressed : [];
  const item = data?.items.find((r) => !suppressed.includes(r.id));
  const blocked =
    otherModal ||
    videoBusy ||
    party.loading ||
    !!(party.state.promotion && !party.state.promotion.completed_at) ||
    path === "/" ||
    path === "/login" ||
    path.startsWith("/c/");
  if (!same || !enabled || blocked || !item) return null;
  const total =
    local.closed +
    Math.max(
      0,
      (data?.total || 0) -
        (data?.items.filter((r) => suppressed.includes(r.id)).length || 0),
    );
  const dismiss = () => {
    const id = item.id;
    setLocal((s) =>
      s.identity === identity && !s.suppressed.includes(id)
        ? { ...s, suppressed: [...s.suppressed, id], closed: s.closed + 1 }
        : s,
    );
    void app
      .send("REMINDER_DISMISS", { message_id: id, guest_id: guest })
      .then((result) => {
        if (result !== "Sincronizado com sucesso.")
          toast.notify(
            "Fechamento salvo neste aparelho. A sincronização está pendente.",
          );
        void refetch();
      })
      .catch(() =>
        toast.notify(
          "Fechamento salvo neste aparelho. A sincronização está pendente.",
        ),
      );
  };
  return (
    <ReminderDialog
      key={identity + ":" + item.id}
      item={item}
      guest={guest!}
      position={local.closed + 1}
      total={total}
      onDismiss={dismiss}
      onUnavailable={() => void refetch()}
    />
  );
}

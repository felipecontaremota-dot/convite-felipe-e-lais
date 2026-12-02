import { useState } from "react";
import { Redirect } from "expo-router";
import { Text, View } from "react-native";
import {
  Button,
  Field,
  Choice,
  Toggle,
  Screen,
  styles,
  useFeedback,
} from "../../components/ui";
import { AdminModal } from "../../components/AdminModal";
import { useApp } from "../../lib/AppProvider";
import { useFxToast } from "../../components/FxToastProvider";
import { LocationCard } from "../location/LocationScreen";
import { ScheduleDateFields } from "../notifications/ScheduleDateFields";
import { scheduleFields, scheduledInstant } from "../notifications/scheduling";
import { useAfter } from "./AfterProvider";
import { afterLocation, normalizedSearch, type AfterContent } from "./domain";
import { saveAfter } from "./api";
import { AppError } from "../../lib/errors";
import { safeHttps } from "../../utils/security";
function Presentation({ content }: { content: AfterContent }) {
  const app = useApp(),
    toast = useFxToast();
  return (
    <View style={{ gap: 18 }}>
      {content.message ? (
        <Text style={styles.text}>{content.message}</Text>
      ) : null}
      <LocationCard
        event={afterLocation(content, app.data!.event)}
        showLogo={false}
        locationUrl={content.location_url}
        mapTitle={"Mapa — " + content.name}
        mapEnabled={!!content.address || content.latitude !== null}
        mapQuery={
          !content.address &&
          content.latitude !== null &&
          content.longitude !== null
            ? content.latitude + "," + content.longitude
            : [content.name, content.address].filter(Boolean).join(", ")
        }
        onCopied={() => toast.notify("Endereço copiado")}
      />
    </View>
  );
}
function Editor({
  initial,
  onClose,
}: {
  initial: AfterContent;
  onClose: () => void;
}) {
  const app = useApp(),
    after = useAfter(),
    feedback = useFeedback();
  const [expectedVersion] = useState(initial.version),
    [name, setName] = useState(initial.name),
    [venueName, setVenueName] = useState(initial.venue_name),
    [message, setMessage] = useState(initial.message),
    [address, setAddress] = useState(initial.address || ""),
    [location, setLocation] = useState(initial.location_url || ""),
    [gps, setGps] = useState(initial.gps_url || ""),
    [lat, setLat] = useState(initial.latitude?.toString() || ""),
    [lng, setLng] = useState(initial.longitude?.toString() || ""),
    [visibility, setVisibility] = useState(initial.management!.visibility),
    [selected, setSelected] = useState(initial.management!.guest_ids),
    [release, setRelease] = useState(
      initial.management!.release_at ? "SCHEDULED" : "NOW",
    ),
    [date, setDate] = useState(
      scheduleFields(initial.management!.release_at || undefined).date,
    ),
    [time, setTime] = useState(
      scheduleFields(initial.management!.release_at || undefined).time,
    ),
    [search, setSearch] = useState(""),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState(false);
  const query = normalizedSearch(search);
  const people = (app.data?.guests || [])
    .filter((g) => normalizedSearch(g.name).includes(query))
    .sort((a, b) =>
      a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }),
    );
  const draft = {
    ...initial,
    name,
    venue_name: venueName,
    message,
    address: address.trim() || null,
    location_url: safeHttps(location),
    gps_url: safeHttps(gps),
    latitude: lat.trim() ? Number(lat.replace(",", ".")) : null,
    longitude: lng.trim() ? Number(lng.replace(",", ".")) : null,
  };
  const validate = () => {
    if (!venueName.trim() || venueName.trim().length > 120)
      throw new AppError(
        "Informe o nome do espaço/local com até 120 caracteres.",
      );
    if (!name.trim() || name.trim().length > 32 || message.length > 4000)
      throw new AppError("Confira o nome e a mensagem.");
    if (
      (location.trim() && !safeHttps(location)) ||
      (gps.trim() && !safeHttps(gps))
    )
      throw new AppError("Informe links HTTPS válidos.");
    if (
      (draft.latitude === null) !== (draft.longitude === null) ||
      (draft.latitude !== null &&
        (!Number.isFinite(draft.latitude) || Math.abs(draft.latitude) > 90)) ||
      (draft.longitude !== null &&
        (!Number.isFinite(draft.longitude) || Math.abs(draft.longitude) > 180))
    )
      throw new AppError(
        "Informe as duas coordenadas válidas ou deixe ambas vazias.",
      );
  };
  if (preview)
    return (
      <AdminModal
        key="preview"
        title={name}
        onClose={() => setPreview(false)}
        premium
      >
        <Presentation content={draft} />
      </AdminModal>
    );
  return (
    <AdminModal
      key="editor"
      title="Configurar espaço"
      premium
      dismissible={!busy}
      onClose={onClose}
    >
      <Text style={styles.heading}>Conteúdo</Text>
      <Field
        label="Nome da tela"
        value={name}
        onChangeText={setName}
        maxLength={32}
      />
      <Field
        label="Mensagem de apresentação"
        value={message}
        onChangeText={setMessage}
        multiline
        maxLength={4000}
      />
      <Text style={styles.heading}>Localização</Text>
      <Field
        label="Nome do espaço/local"
        value={venueName}
        onChangeText={setVenueName}
        maxLength={120}
      />
      <Field
        label="Endereço completo"
        value={address}
        onChangeText={setAddress}
        multiline
        maxLength={3000}
      />
      <Field
        label="Link da localização"
        value={location}
        onChangeText={setLocation}
        autoCapitalize="none"
        keyboardType="url"
        maxLength={2048}
      />
      <Field
        label="Link de GPS"
        value={gps}
        onChangeText={setGps}
        autoCapitalize="none"
        keyboardType="url"
        maxLength={2048}
      />
      <Field
        label="Latitude (opcional)"
        value={lat}
        onChangeText={setLat}
        keyboardType="numbers-and-punctuation"
      />
      <Field
        label="Longitude (opcional)"
        value={lng}
        onChangeText={setLng}
        keyboardType="numbers-and-punctuation"
      />
      <Text style={styles.heading}>Visibilidade e liberação</Text>
      <Choice
        stacked
        value={visibility}
        onChange={(v) => setVisibility(v as typeof visibility)}
        options={[
          { value: "ADMINS", label: "Somente administradores" },
          {
            value: "SELECTED",
            label: "Administradores e convidados selecionados",
          },
          {
            value: "CONFIRMED",
            label: "Administradores e convidados com presença confirmada",
          },
          { value: "ALL", label: "Administradores e todos os convidados" },
        ]}
      />
      {visibility === "SELECTED" ? (
        <>
          <Field
            label="Pesquisar convidados"
            value={search}
            onChangeText={setSearch}
          />
          <Text style={styles.small}>
            {selected.length} convidado(s) selecionado(s)
          </Text>
          {people.map((g) => (
            <Toggle
              key={g.id}
              label={
                g.name +
                " — " +
                (app.data?.invitations.find((i) => i.id === g.invitation_id)
                  ?.name || "Convite")
              }
              value={selected.includes(g.id)}
              onChange={(v) =>
                setSelected((ids) =>
                  v
                    ? [...new Set([...ids, g.id])]
                    : ids.filter((id) => id !== g.id),
                )
              }
            />
          ))}
        </>
      ) : null}
      <Choice
        stacked
        value={release}
        onChange={setRelease}
        options={[
          { value: "NOW", label: "Disponibilizar imediatamente" },
          { value: "SCHEDULED", label: "Programar data e horário" },
        ]}
      />
      {release === "SCHEDULED" ? (
        <>
          <Text style={styles.small}>
            Horário de Brasília · America/Sao_Paulo
          </Text>
          <ScheduleDateFields
            date={date}
            time={time}
            setDate={setDate}
            setTime={setTime}
          />
        </>
      ) : null}
      <Button
        secondary
        title="Pré-visualizar tela"
        onPress={() =>
          void feedback.run(async () => {
            validate();
            setPreview(true);
            return "";
          })
        }
      />
      <Button
        title={busy ? "Salvando…" : "Salvar configuração"}
        disabled={busy || !app.online}
        onPress={async () => {
          if (busy) return;
          setBusy(true);
          try {
            await feedback.run(async () => {
              validate();
              let releaseAt: string | null = null;
              if (release === "SCHEDULED") {
                try {
                  releaseAt = scheduledInstant(date, time, -Infinity);
                } catch {
                  throw new AppError(
                    "Informe data e horário válidos para a liberação.",
                  );
                }
              }
              await saveAfter(expectedVersion, {
                name: name.trim(),
                venue_name: venueName.trim(),
                message,
                address: draft.address,
                location_url: draft.location_url,
                gps_url: draft.gps_url,
                latitude: draft.latitude,
                longitude: draft.longitude,
                visibility,
                release_at: releaseAt,
                guest_ids: selected,
              });
              await after.refresh();
              onClose();
              return "";
            });
          } finally {
            setBusy(false);
          }
        }}
      />
      {feedback.node}
    </AdminModal>
  );
}
export function AfterScreen() {
  const app = useApp(),
    after = useAfter(),
    [editing, setEditing] = useState(false),
    [preview, setPreview] = useState(false);
  if (app.loading || after.loading)
    return <Text accessibilityLiveRegion="polite">Carregando…</Text>;
  if (!after.content && app.data?.role === "ADMIN")
    return (
      <Screen section="admin" title="Airbnb">
        <Text>
          Não foi possível carregar o espaço. Verifique sua conexão e tente
          novamente.
        </Text>
        <Button
          title="Carregar dados novamente"
          onPress={() => void after.refresh()}
        />
      </Screen>
    );
  if (!after.content)
    return (
      <Redirect
        href={
          app.data?.role === "ADMIN"
            ? "/painel"
            : app.data?.role
              ? "/inicio"
              : "/"
        }
      />
    );
  const admin = app.data?.role === "ADMIN" && !!after.content.management;
  return (
    <Screen section={admin ? "admin" : "guest"} title={after.content.name}>
      {admin ? (
        <>
          <Button title="Configurar espaço" onPress={() => setEditing(true)} />
          <Button
            secondary
            title="Pré-visualizar tela"
            onPress={() => setPreview(true)}
          />
        </>
      ) : null}
      <Presentation content={after.content} />
      {editing && admin ? (
        <Editor initial={after.content} onClose={() => setEditing(false)} />
      ) : null}
      {preview && admin ? (
        <AdminModal
          title={after.content.name}
          onClose={() => setPreview(false)}
          premium
        >
          <Presentation content={after.content} />
        </AdminModal>
      ) : null}
    </Screen>
  );
}

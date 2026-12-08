import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { AdminModal } from "../../components/AdminModal";
import { Button, styles } from "../../components/ui";
import { Select } from "../../components/adminUi";
import {
  CameraCapture,
  type CameraDevice,
  type CameraDiagnostic,
} from "./cameraCapture";
import { createQrDetector, type QrDetector } from "./qrDecoder.web";
export function CameraScanner({
  onScan,
  onClose,
  paused = false,
}: {
  onScan: (value: string) => void;
  onClose: () => void;
  paused?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null),
    capture = useRef<CameraCapture | null>(null);
  const latest = useRef({ onScan, paused });
  const selectedDevice = useRef("");
  useLayoutEffect(() => {
    latest.current = { onScan, paused };
  }, [onScan, paused]);
  const [ready, setReady] = useState(false),
    [error, setError] = useState(() =>
      typeof navigator !== "undefined" && !navigator.mediaDevices?.getUserMedia
        ? "Câmera indisponível. Use um navegador compatível em HTTPS ou a busca manual."
        : "",
    ),
    [devices, setDevices] = useState<CameraDevice[]>([]),
    [selected, setSelected] = useState(""),
    [diagnostic, setDiagnostic] = useState<CameraDiagnostic | null>(null),
    [showDiagnostic, setShowDiagnostic] = useState(false);
  const last = useRef<string | null>(null),
    [decoderError, setDecoderError] = useState(false);
  useEffect(() => {
    let mounted = true;
    const element = video.current;
    if (!navigator.mediaDevices?.getUserMedia) return;
    const controller = new CameraCapture(navigator.mediaDevices, {
      stream: (stream) => {
        if (!mounted || !video.current) return;
        setReady(false);
        last.current = null;
        const el = video.current;
        el.srcObject = stream;
        if (stream)
          void el.play().catch(() => {
            if (mounted)
              setError(
                "Toque em Tentar abrir câmera novamente ou use a busca manual.",
              );
          });
      },
      devices: (d) => {
        if (mounted) setDevices(d);
      },
      diagnostic: (d) => {
        if (mounted) setDiagnostic(d);
      },
      error: (name) => {
        if (mounted) {
          setReady(false);
          setError(
            name === "NotAllowedError"
              ? "Câmera não autorizada ou indisponível. Libere o acesso nas configurações do navegador ou use a busca manual."
              : "Não foi possível iniciar a câmera. Tente outra câmera ou use a busca manual.",
          );
        }
      },
    });
    capture.current = controller;
    void controller.start();
    const visibility = () => {
      if (document.hidden) controller.stop();
      else {
        setError("");
        void controller.start(selectedDevice.current || undefined);
      }
    };
    const pagehide = () => controller.stop();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pagehide);
    return () => {
      mounted = false;
      controller.dispose();
      capture.current = null;
      if (element) element.srcObject = null;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pagehide);
    };
  }, []);
  useEffect(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      detector: QrDetector | undefined;
    const scan = async () => {
      try {
        const el = video.current;
        if (
          !stopped &&
          !latest.current.paused &&
          el &&
          el.readyState >= 2 &&
          el.videoWidth > 0 &&
          el.videoHeight > 0
        ) {
          detector ??= await createQrDetector();
          if (stopped) return;
          const results = await detector.detect(el);
          if (!stopped) setDecoderError(false);
          if (!stopped && !latest.current.paused) {
            const value = results[0]?.rawValue;
            if (value && value !== last.current) {
              last.current = value;
              latest.current.onScan(value);
            }
          }
        }
      } catch {
        if (!stopped) setDecoderError(true);
      } finally {
        if (!stopped) timer = setTimeout(scan, 300);
      }
    };
    void scan();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  const restart = (id = selected) => {
    setError("");
    setDecoderError(false);
    setReady(false);
    void capture.current?.start(id || undefined);
  };
  return (
    <AdminModal title="Ler QR Code" onClose={onClose} captureKeyboard>
      {!ready && !error ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Preparando câmera. Autorize o acesso quando solicitado.
        </Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <View
        testID="camera-preview"
        style={{
          height: 280,
          minHeight: 280,
          flexShrink: 0,
          overflow: "hidden",
          display: error ? "none" : "flex",
        }}
      >
        <video
          ref={video}
          autoPlay
          muted
          playsInline
          aria-label="Pré-visualização da câmera"
          onLoadedData={() => setReady(true)}
          style={{
            display: "block",
            width: "100%",
            height: 280,
            objectFit: "contain",
          }}
        />
      </View>
      {ready && !error ? (
        <Text style={styles.text}>
          Aponte a câmera para o QR Code individual.
        </Text>
      ) : null}
      {devices.length > 1 ? (
        <Select
          label="Câmera para leitura"
          value={selected}
          onChange={(id) => {
            selectedDevice.current = id;
            setSelected(id);
            restart(id);
          }}
          options={[
            { value: "", label: "Traseira automática" },
            ...devices
              .filter((d) => d.deviceId)
              .map((d, i) => ({
                value: d.deviceId,
                label: d.label || `Câmera ${i + 1}`,
              })),
          ]}
        />
      ) : null}
      {error ? (
        <Button
          title="Tentar abrir câmera novamente"
          onPress={() => restart()}
        />
      ) : null}
      {decoderError ? (
        <Text style={styles.small}>
          Leitor indisponível ou inicializando. Se persistir, utilize a busca
          manual.
        </Text>
      ) : null}
      <Button
        secondary
        title={
          showDiagnostic
            ? "Ocultar diagnóstico da câmera"
            : "Diagnóstico da câmera"
        }
        onPress={() => setShowDiagnostic(!showDiagnostic)}
      />
      {showDiagnostic ? (
        <Text selectable style={styles.small}>
          {JSON.stringify(
            { browser: navigator.userAgent, ...diagnostic },
            null,
            2,
          )}
        </Text>
      ) : null}
      <Button
        secondary
        title="Fechar câmera e usar busca manual"
        onPress={onClose}
      />
    </AdminModal>
  );
}

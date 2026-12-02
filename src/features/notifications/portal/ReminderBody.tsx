import React, { useEffect, useState } from "react";
import { ActivityIndicator, Image, Platform, Text, View } from "react-native";
import { styles } from "../../../components/ui";
import { theme } from "../../../theme/tokens";
import { openExternal } from "../../../utils/externalLinks";
import { inlineParts, reminderBlocks } from "./domain";
function ReminderImage({ src, alt }: { src: string; alt: string }) {
  const [ratio, setRatio] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    if (Platform.OS !== "web")
      Image.getSize(
        src,
        (w, h) => {
          if (active && w > 0 && h > 0) setRatio(w / h);
        },
        () => {
          if (active) setRatio(-1);
        },
      );
    return () => {
      active = false;
    };
  }, [src]);
  if (Platform.OS === "web")
    return React.createElement("img", {
      src,
      alt,
      referrerPolicy: "no-referrer",
      style: {
        display: "block",
        width: "100%",
        height: "auto",
        maxWidth: "100%",
        objectFit: "contain",
      },
    });
  if (ratio === null)
    return (
      <ActivityIndicator accessibilityLabel="Carregando imagem do lembrete" />
    );
  if (ratio < 0)
    return (
      <Text accessibilityRole="link" onPress={() => void openExternal(src)}>
        {alt || src}
      </Text>
    );
  return (
    <Image
      source={{ uri: src }}
      accessibilityLabel={alt}
      style={{ width: "100%", aspectRatio: ratio }}
      resizeMode="contain"
    />
  );
}
export function ReminderBody({ content }: { content: string }) {
  return (
    <View style={{ gap: 12 }}>
      {reminderBlocks(content).map((block, index) =>
        "image" in block ? (
          <ReminderImage key={index} src={block.image} alt={block.alt} />
        ) : (
          <Text key={index} style={styles.text}>
            {inlineParts(block.text).map((p, i) =>
              p.url && Platform.OS === "web" ? (
                React.createElement(
                  "a",
                  {
                    key: i,
                    href: p.url,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    style: {
                      color: theme.colors.secondary,
                      fontWeight: p.bold ? "700" : undefined,
                      overflowWrap: "anywhere",
                    },
                  },
                  p.text,
                )
              ) : (
                <Text
                  key={i}
                  style={{
                    fontWeight: p.bold ? "700" : undefined,
                    color: p.url ? theme.colors.secondary : undefined,
                  }}
                  accessibilityRole={p.url ? "link" : undefined}
                  onPress={p.url ? () => void openExternal(p.url!) : undefined}
                >
                  {p.text}
                </Text>
              ),
            )}
          </Text>
        ),
      )}
    </View>
  );
}

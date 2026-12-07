export function ReminderPreview({
  html,
  title = "Pré-visualização fictícia do e-mail de 10 dias",
}: {
  html: string;
  text: string;
  title?: string;
}) {
  return (
    <iframe
      title={title}
      sandbox=""
      srcDoc={html}
      style={{ width: "100%", height: 640, border: 0, maxWidth: 640 }}
    />
  );
}

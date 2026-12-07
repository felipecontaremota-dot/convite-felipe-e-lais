// One pure renderer for ADMIN preview, tests and production delivery.
export const thanksSubject = "Que alegria ter você aqui com a gente! 💙💍";
export const thanksBody = `Olá, **{{nome}}!** 🥰

**O grande dia chegou e você está aqui!**

Depois de tantos meses de planejamento, preparativos e ansiedade, finalmente chegou o momento de celebrarmos o nosso amor ao lado das pessoas que fazem parte da nossa história.

Queremos agradecer por ter reservado um tempinho da sua vida para compartilhar conosco um dos dias mais especiais das nossas vidas.

Sua presença torna esse momento ainda mais bonito, feliz e inesquecível! 💙

Agora, aproveite cada instante! Sorria, dance, brinde, tire muitas fotos e divirta-se. Preparamos tudo com muito carinho para que você também guarde lindas lembranças deste dia.

**Afinal, o casamento é nosso, mas a festa é de todos nós!** 🥂

Que alegria poder celebrar esse novo capítulo da nossa história com você!

**Obrigado por fazer parte do nosso grande dia!**

Com todo o nosso amor e carinho,

**Felipe & Laís** 💍💙

*15 de dezembro de 2026 — Um dia para guardar para sempre na memória e no coração.*`;
export function thanksContentError(subject: string, body: string) {
  if (!subject.trim() || subject.length > 200 || /[\r\n{}]/.test(subject))
    return "Informe um assunto válido.";
  if (
    !body.trim() ||
    body.length > 8000 ||
    !body.includes("{{nome}}") ||
    /[{}]/.test(body.replaceAll("{{nome}}", ""))
  )
    return "Preserve {{nome}} na mensagem; outros placeholders não são permitidos.";
  return "";
}
export function thanksImageValid(value: string, base: string) {
  if (!value) return true;
  try {
    const u = new URL(value),
      root = new URL(base);
    return (
      u.protocol === "https:" &&
      u.origin === root.origin &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname.startsWith("/storage/v1/object/public/convites-assets/") &&
      !/%2f|%5c|\.\./i.test(u.pathname)
    );
  } catch {
    return false;
  }
}
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export function thanksTemplate(
  subject: string,
  body: string,
  name: string,
  image = "",
) {
  if (thanksContentError(subject, body)) throw Error("invalid thanks content");
  const first = name.trim().split(/\s+/u)[0] || "Convidado";
  // Interpolate after escaping/formatting so names cannot inject HTML or markdown.
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => {
      const safe = escape(p)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>")
        .replace(/\n/g, "<br>");
      return `<p style="margin:0 0 20px;line-height:1.7">${safe.replaceAll("{{nome}}", () => escape(first))}</p>`;
    })
    .join("");
  return {
    title: subject,
    text: body
      .replaceAll("{{nome}}", () => first)
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1"),
    html: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#F5F9FD;color:#18324F;font-family:Georgia,serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="600" style="width:100%;max-width:600px;background:#fff;border:1px solid #C3D9EE;border-radius:20px" cellpadding="0" cellspacing="0"><tr><td style="padding:32px 24px"><p style="text-align:center;font-size:28px;color:#18324F;margin:0 0 24px">Felipe &amp; Laís</p>${image ? `<img src="${escape(image)}" alt="Que alegria ter você aqui!" width="552" style="display:block;width:100%;height:auto;margin:0 0 24px;border:0">` : ""}${paragraphs}</td></tr></table></td></tr></table></body></html>`,
  };
}

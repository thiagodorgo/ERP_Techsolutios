// B-EMAIL-SES — os dois e-mails de conta (convite e recuperação de senha), em PT-BR, texto + HTML.
//
// O token vai no FRAGMENTO do link (`#t=`): o navegador não manda fragmento ao servidor, então ele não cai em log de
// acesso, proxy nem `Referer`. A página lê o fragmento e posta o token no corpo das rotas que já existem. Nada de
// organização no corpo (o token já carrega a organização, selado), nenhuma senha, nenhuma imagem, rastreio ou script.
// A validade escrita vem das constantes do serviço, nunca de número solto.
import type { TransactionalEmail } from "../../../infra/email/transactional-email.js";
import { INVITATION_TTL_MS, PASSWORD_RECOVERY_TTL_MS } from "./account-security.service.js";

export function buildAccountActionLink(baseUrl: string, path: "/accept-invitation" | "/reset-password", token: string): string {
  return `${baseUrl}${path}#t=${encodeURIComponent(token)}`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function describeTtl(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "1 hora" : `${hours} horas`;
  }
  return minutes === 1 ? "1 minuto" : `${minutes} minutos`;
}

function renderHtml(paragraphsBefore: readonly string[], link: string, buttonLabel: string, paragraphsAfter: readonly string[]): string {
  const safeLink = escapeHtml(link);
  const paragraph = (text: string): string => `<p>${escapeHtml(text)}</p>`;
  return [
    "<!DOCTYPE html>",
    "<html lang=\"pt-BR\"><head><meta charset=\"UTF-8\"></head><body>",
    ...paragraphsBefore.map(paragraph),
    `<p><a href="${safeLink}">${escapeHtml(buttonLabel)}</a></p>`,
    `<p>${safeLink}</p>`,
    ...paragraphsAfter.map(paragraph),
    "</body></html>",
  ].join("\n");
}

export function buildInvitationEmail(input: { readonly to: string; readonly link: string }): TransactionalEmail {
  const ttl = describeTtl(INVITATION_TTL_MS);
  const before = [
    "Você recebeu um convite para acessar o sistema.",
    "Para criar a sua senha, abra o link abaixo.",
    `Ele vale por ${ttl} e só pode ser usado uma vez.`,
  ];
  const after = ["Se você não esperava este convite, ignore este e-mail."];
  return {
    to: input.to,
    subject: "Seu acesso ao sistema",
    text: [before.join(" "), "", input.link, "", ...after].join("\n"),
    html: renderHtml(before, input.link, "Criar a minha senha", after),
  };
}

export function buildPasswordRecoveryEmail(input: { readonly to: string; readonly link: string }): TransactionalEmail {
  const ttl = describeTtl(PASSWORD_RECOVERY_TTL_MS);
  const before = [
    "Recebemos um pedido para redefinir a sua senha.",
    "Abra o link abaixo para criar uma senha nova.",
    `Ele vale por ${ttl} e só pode ser usado uma vez.`,
  ];
  const after = ["Se você não pediu, ignore este e-mail; a sua senha continua a mesma."];
  return {
    to: input.to,
    subject: "Redefinição de senha",
    text: [before.join(" "), "", input.link, "", ...after].join("\n"),
    html: renderHtml(before, input.link, "Criar uma senha nova", after),
  };
}

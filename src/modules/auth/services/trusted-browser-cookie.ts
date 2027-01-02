import { createHash } from "node:crypto";

import type { CookieOptions, Request, Response } from "express";

import { env } from "../../../config/env.js";
import { TRUSTED_BROWSER_TTL_MS } from "./account-security.service.js";

// B-MFA-CONFIAR-30 — o cookie da confiança. Um por pessoa e organização (o nome leva um resumo do par), só para as rotas
// de autenticação, sem `Domain` (fica só no endereço da API). O valor é o segredo: nunca vai ao log nem ao corpo.
export const TRUSTED_BROWSER_COOKIE_LIMIT = 10;
const COOKIE_PREFIX = "__Secure-ps-conf-";
const COOKIE_NAME = /^__Secure-ps-conf-[0-9a-f]{16}$/;
const COOKIE_ATTRIBUTES: CookieOptions = { httpOnly: true, secure: true, sameSite: "strict", path: "/api/v1/auth" };

export function trustedBrowserCookieName(tenantId: string, userId: string): string {
  return COOKIE_PREFIX + createHash("sha256").update(`${tenantId}:${userId}`).digest("hex").slice(0, 16);
}

// O cookie só é lido ou criado quando o pedido vem de uma tela nossa. Sem lista configurada (só fora de produção), basta
// a origem existir; em produção a lista vazia recusa.
export function isTrustedBrowserOrigin(
  request: Request,
  allowed: readonly string[] = env.CORS_ORIGINS,
  production: boolean = env.NODE_ENV === "production",
): boolean {
  const origin = request.headers.origin;
  if (typeof origin !== "string" || origin === "") return false;
  return allowed.length > 0 ? allowed.includes(origin) : !production;
}

export function readTrustedBrowserSecret(request: Request, tenantId: string, userId: string): string | null {
  const name = trustedBrowserCookieName(tenantId, userId);
  return receivedCookies(request).find((cookie) => cookie.name === name)?.value ?? null;
}

export function setTrustedBrowserCookie(
  request: Request,
  response: Response,
  input: { readonly tenantId: string; readonly userId: string; readonly secret: string },
): void {
  const name = trustedBrowserCookieName(input.tenantId, input.userId);
  // O navegador manda os mais antigos primeiro (RFC 6265, 5.4): sobram os mais novos.
  const others = [...new Set(receivedCookies(request).map((cookie) => cookie.name))].filter((other) => other !== name);
  for (const excess of others.slice(0, Math.max(0, others.length - (TRUSTED_BROWSER_COOKIE_LIMIT - 1)))) {
    response.cookie(excess, "", { ...COOKIE_ATTRIBUTES, maxAge: 0 });
  }
  response.cookie(name, input.secret, { ...COOKIE_ATTRIBUTES, maxAge: TRUSTED_BROWSER_TTL_MS });
}

export function clearTrustedBrowserCookie(response: Response, tenantId: string, userId: string): void {
  response.cookie(trustedBrowserCookieName(tenantId, userId), "", { ...COOKIE_ATTRIBUTES, maxAge: 0 });
}

function receivedCookies(request: Request): { name: string; value: string }[] {
  return (request.headers.cookie ?? "").split(";").flatMap((part) => {
    const separator = part.indexOf("=");
    const name = part.slice(0, separator).trim();
    return separator > 0 && COOKIE_NAME.test(name) ? [{ name, value: part.slice(separator + 1).trim() }] : [];
  });
}

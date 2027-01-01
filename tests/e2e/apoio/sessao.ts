import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type APIRequestContext, type Response, type Page } from "@playwright/test";

import { generateTotp } from "../../../src/modules/auth/services/account-security.crypto.js";

export const SESSAO_ADMIN = "test-results/.auth/admin-demo.json";
export const DEMO_EMAIL = process.env.E2E_DEMO_ADMIN_EMAIL ?? "admin.demo@example.com";
export const DEMO_PASSWORD = process.env.DEMO_ADMIN_PASSWORD ?? "ChangeMe123!";
export const PLATFORM_EMAIL = process.env.E2E_PLATFORM_EMAIL ?? "platform.admin@erp.local";
export const PLATFORM_PASSWORD = process.env.E2E_PLATFORM_PASSWORD ?? "platform-admin-dev-password";
export const DEMO_ORGANIZATION = "Organização Demonstração";

// B-LEG-M11-05F (E3-2b) — o 2º fator do administrador demo. A chave TOTP fica SÓ no estado de teste do
// Playwright (`test-results/`, fora do git); nunca em arquivo versionado nem no seed.
export const ARQUIVO_TOTP = "test-results/.auth/totp.json";
const apiPort = process.env.E2E_API_PORT ?? "3442";
const apiBaseUrl = process.env.E2E_API_BASE_URL ?? `http://127.0.0.1:${apiPort}/api/v1`;

function lerSegredos(): Record<string, string> {
  if (!existsSync(ARQUIVO_TOTP)) return {};

  return JSON.parse(readFileSync(ARQUIVO_TOTP, "utf8")) as Record<string, string>;
}

export function segredoTotp(email: string): string | undefined {
  return lerSegredos()[email];
}

export function guardarSegredoTotp(email: string, secret: string): void {
  mkdirSync(path.dirname(ARQUIVO_TOTP), { recursive: true });
  writeFileSync(ARQUIVO_TOTP, JSON.stringify({ ...lerSegredos(), [email]: secret }), "utf8");
}

// Confirmado o cadastro, a tela troca de documento e o navegador descarta o corpo da resposta. Ele é lido na passagem,
// antes de chegar à tela, e segue intacto para ela.
// A rota fica registrada: com `times: 1` o Playwright desliga a interceptação enquanto a tela troca de documento.
export async function guardarCorpoDaConfirmacao(page: Page): Promise<() => unknown> {
  let corpo: unknown;
  await page.route("**/api/v1/auth/mfa/challenge/confirm", async (route) => {
    const resposta = await route.fetch();
    corpo = await resposta.json();
    await route.fulfill({ response: resposta });
  });
  return () => corpo;
}

export function esquecerSegredoTotp(email: string): void {
  const segredos = lerSegredos();

  delete segredos[email];
  mkdirSync(path.dirname(ARQUIVO_TOTP), { recursive: true });
  writeFileSync(ARQUIVO_TOTP, JSON.stringify(segredos), "utf8");
}

// Cadastro do autenticador PELA API (o preparo): login -> MFA_ENROLLMENT_REQUIRED -> challenge/enroll ->
// challenge/confirm com o código gerado por `generateTotp`. Sem dependência nova.
export async function cadastrarSegundoFatorPorApi(
  request: APIRequestContext,
  email: string,
  password: string,
): Promise<void> {
  const login = await request.post(`${apiBaseUrl}/auth/login`, { data: { email, password } });
  const corpo = (await login.json()) as { error?: { code?: string; challenge_token?: string } };

  if (login.status() === 200) return;

  if (corpo?.error?.code !== "MFA_ENROLLMENT_REQUIRED") {
    throw new Error(`e2e: preparo do 2º fator respondeu ${login.status()} ${JSON.stringify(corpo).slice(0, 200)}`);
  }

  const challengeToken = String(corpo.error.challenge_token ?? "");
  const inicio = await request.post(`${apiBaseUrl}/auth/mfa/challenge/enroll`, { data: { challengeToken } });

  if (inicio.status() !== 201) {
    throw new Error(`e2e: cadastro do autenticador respondeu ${inicio.status()}`);
  }

  const secret = String(((await inicio.json()) as { data?: { secret?: string } }).data?.secret ?? "");
  const confirmacao = await request.post(`${apiBaseUrl}/auth/mfa/challenge/confirm`, {
    data: { challengeToken, code: generateTotp(secret).code },
  });

  if (confirmacao.status() !== 200) {
    throw new Error(`e2e: confirmação do autenticador respondeu ${confirmacao.status()}`);
  }

  guardarSegredoTotp(email, secret);
}

// O ajudante de DUAS ETAPAS: o login de quem é obrigado ao 2º fator devolve 401 com o passe do desafio;
// a segunda etapa roda PELA INTERFACE (cadastro + código, ou só o código) e a
// resposta devolvida é a da etapa que CONCLUI o login — por isso o `expect(...).toBe(200)` do caso segue.
export async function entrarPelaTelaComSegundoFator(
  page: Page,
  email: string,
  password: string,
): Promise<Response> {
  const response = await entrarPelaTela(page, email, password);

  if (response.status() !== 401) return response;

  const corpo = (await response.json()) as { error?: { code?: string } };
  const codigo = corpo?.error?.code;

  if (codigo === "MFA_ENROLLMENT_REQUIRED") {
    await expect(page.getByText("Proteja sua conta", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Não consigo ler o QR", exact: true }).click();
    const secret = (await page.locator(".ps-login__form code").first().innerText()).replace(/\s+/g, "");

    await page.locator(".ps-login__input").fill(generateTotp(secret).code);

    const confirmacao = page.waitForResponse(
      (resposta) => resposta.url().endsWith("/api/v1/auth/mfa/challenge/confirm") && resposta.request().method() === "POST",
    );

    const corpoDaConfirmacao = await guardarCorpoDaConfirmacao(page);
    await page.getByRole("button", { name: "Confirmar", exact: true }).click();

    const resposta = await confirmacao;

    guardarSegredoTotp(email, secret);
    expect(corpoDaConfirmacao()).toMatchObject({ data: { recovery_codes: [] } });
    await expect(page).toHaveURL(/\/(?:select-context|platform\/[^?#]+)$/);
    await expect(page.getByLabel("Guardei meus códigos")).toHaveCount(0);

    return resposta;
  }

  if (codigo === "MFA_REQUIRED") {
    const secret = segredoTotp(email);

    if (!secret) {
      throw new Error(`e2e: 2º fator exigido para ${email} sem chave cadastrada no estado de teste`);
    }

    await expect(page.getByText("Confirme que é você", { exact: true })).toBeVisible();
    await page.getByLabel("Código de 6 dígitos").fill(generateTotp(secret).code);

    const verificacao = page.waitForResponse(
      (resposta) => resposta.url().endsWith("/api/v1/auth/mfa/verify") && resposta.request().method() === "POST",
    );

    await page.getByRole("button", { name: "Confirmar", exact: true }).click();

    return await verificacao;
  }

  return response;
}

export async function entrarPelaTela(page: Page, email: string, password: string) {
  await page.goto("/login");
  const responsePromise = page.waitForResponse(
    (response) => response.url().endsWith("/api/v1/auth/login") && response.request().method() === "POST",
  );
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  const response = await responsePromise;
  test.info().annotations.push({ type: "e2e-login", description: email });

  if (response.status() === 429) {
    throw new Error("e2e: o freio de login respondeu 429 — o orçamento de logins pela tela estourou");
  }

  return response;
}

export async function escolherOrganizacaoDemo(page: Page): Promise<void> {
  await expect(page.getByText("Selecione a organização", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(DEMO_ORGANIZATION) }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

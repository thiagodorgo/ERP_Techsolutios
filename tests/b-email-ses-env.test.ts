// B-EMAIL-SES — T-03 · CA-03: o portão de configuração do e-mail transacional (env.ts, `superRefine`).
// `disabled` é o padrão e não exige nada; com `ses` (em qualquer ambiente) o boot exige região AWS, remetente válido e
// base do link exatamente `https://<host>`. A mensagem nomeia a variável e NUNCA ecoa o valor recusado. Não existe
// variável de chave de acesso do SES. Vermelho-controle: M-03 (`https?` aceita `http://`).
import assert from "node:assert/strict";
import test from "node:test";

import { envSchema } from "../src/config/env.js";

// Molde: `tests/cors-env.test.ts` (PROD_BASE satisfaz os demais portões de produção).
const PROD_BASE = {
  NODE_ENV: "production",
  JWT_SECRET: "a-real-production-secret-with-32-plus-chars",
  JWT_REFRESH_SECRET: "a-real-production-refresh-secret",
  PORTAL_SESSION_SECRET: "a-real-production-portal-session-secret",
  PORTAL_LOG_SECRET: "a-real-production-portal-log-secret",
  PORTAL_AUTHORITY_SESSION_SECRET: "a-real-production-authority-session-secret",
  PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: "a-real-production-authority-mobile-session-secret",
  PORTAL_TENANT_ID: "00000000-0000-0000-0000-000000000001",
  PORTAL_CORS_ORIGIN: "https://consulta.exemplo.com",
  CORE_SAAS_PERSISTENCE: "prisma",
  DATABASE_URL: "postgresql://erp:erp@db.interno.exemplo.com:5432/erp?schema=public",
  JOBS_WORKER_ENABLED: "true",
  REDIS_URL: "redis://redis.interno.exemplo.com:6379",
  CHECKLIST_STORAGE_PROVIDER: "s3",
  CHECKLIST_STORAGE_S3_BUCKET: "erp-teste-evidencia",
  CHECKLIST_STORAGE_S3_REGION: "us-east-1",
  CHECKLIST_STORAGE_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com",
  CORS_ORIGIN: "https://app.exemplo.com",
};

const SES_OK = {
  EMAIL_DELIVERY_PROVIDER: "ses",
  EMAIL_SES_REGION: "sa-east-1",
  EMAIL_FROM_ADDRESS: "nao-responda@exemplo.com.br",
  EMAIL_LINK_BASE_URL: "https://erp.exemplo.com.br",
  BILLING_WEBHOOK_TRUSTED_PROXY_HOPS: "1",
};

function emailIssues(input: Record<string, string>): Array<{ path: string; message: string }> {
  const result = envSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues
    .filter((issue) => String(issue.path[0] ?? "").startsWith("EMAIL_"))
    .map((issue) => ({ path: String(issue.path[0]), message: issue.message }));
}

test("T-03 · CA-03: a base de produção sem e-mail sobe e o padrão é disabled", () => {
  const result = envSchema.safeParse({ ...PROD_BASE });
  assert.equal(result.success, true, JSON.stringify(result.success ? null : result.error.issues));
  if (result.success) {
    assert.equal(result.data.EMAIL_DELIVERY_PROVIDER, "disabled");
    assert.equal(result.data.EMAIL_SES_REGION, "sa-east-1");
    assert.equal(result.data.EMAIL_SEND_TIMEOUT_MS, 5000);
  }
});

test("T-03 · CA-03: ses completo em produção é aceito", () => {
  const result = envSchema.safeParse({ ...PROD_BASE, ...SES_OK, EMAIL_FROM_NAME: "Sistema", EMAIL_SES_CONFIGURATION_SET: "erp_envio-1" });
  assert.equal(result.success, true, JSON.stringify(result.success ? null : result.error.issues));
});

const REFUSED: Array<[string, string, string]> = [
  ["EMAIL_LINK_BASE_URL", "http://erp.exemplo.com.br", "http"],
  ["EMAIL_LINK_BASE_URL", "https://erp.exemplo.com.br/caminho", "caminho"],
  ["EMAIL_LINK_BASE_URL", "https://erp.exemplo.com.br?x=1", "consulta"],
  ["EMAIL_LINK_BASE_URL", "https://erp.exemplo.com.br#f", "fragmento"],
  ["EMAIL_LINK_BASE_URL", "https://erp.exemplo.com.br:443", "porta"],
  ["EMAIL_LINK_BASE_URL", "https://usuario@erp.exemplo.com.br", "usuario"],
  ["EMAIL_LINK_BASE_URL", "https://erp.exemplo.com.br/", "barra final"],
  ["EMAIL_LINK_BASE_URL", "https://erp_x.exemplo.com.br", "sublinhado"],
  ["EMAIL_LINK_BASE_URL", "", "vazio"],
  ["EMAIL_FROM_ADDRESS", "", "remetente vazio"],
  ["EMAIL_FROM_ADDRESS", "sem-arroba.exemplo.com.br", "remetente inválido"],
  ["EMAIL_SES_REGION", "sao-paulo", "região"],
  ["EMAIL_FROM_NAME", "Nome <x@y.z>", "nome com <"],
  ["EMAIL_SES_CONFIGURATION_SET", "conjunto com espaço", "configuration set"],
];

for (const [key, value, label] of REFUSED) {
  test(`T-03 · CA-03: ses com ${key} recusado (${label}); a mensagem nomeia a variável e não ecoa o valor`, () => {
    const issues = emailIssues({ ...PROD_BASE, ...SES_OK, [key]: value });
    const mine = issues.filter((issue) => issue.path === key);
    assert.equal(mine.length, 1, JSON.stringify(issues));
    assert.ok(mine[0]!.message.includes(key));
    if (value !== "") assert.equal(mine[0]!.message.includes(value), false);
  });
}

test("T-03 · CA-03: fora de produção, ses incompleto também recusa o boot; disabled não exige nada", () => {
  const dev = emailIssues({ NODE_ENV: "development", EMAIL_DELIVERY_PROVIDER: "ses" });
  assert.deepEqual(dev.map((issue) => issue.path).sort(), ["EMAIL_FROM_ADDRESS", "EMAIL_LINK_BASE_URL"]);
  assert.deepEqual(emailIssues({ NODE_ENV: "development" }), []);
  assert.deepEqual(emailIssues({ NODE_ENV: "development", EMAIL_DELIVERY_PROVIDER: "disabled", EMAIL_LINK_BASE_URL: "http://x" }), []);
});

test("T-03 · CA-03: não existe variável de chave de acesso do SES", () => {
  const emailKeys = Object.keys(envSchema.innerType().shape).filter((key) => key.startsWith("EMAIL_"));
  assert.deepEqual(emailKeys.sort(), [
    "EMAIL_DELIVERY_PROVIDER",
    "EMAIL_FROM_ADDRESS",
    "EMAIL_FROM_NAME",
    "EMAIL_LINK_BASE_URL",
    "EMAIL_SEND_TIMEOUT_MS",
    "EMAIL_SES_CONFIGURATION_SET",
    "EMAIL_SES_REGION",
  ]);
  assert.equal(emailKeys.some((key) => /ACCESS_KEY|SECRET/.test(key)), false);
});

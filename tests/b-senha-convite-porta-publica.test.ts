// B-SENHA-CONVITE (F2) — a porta pública do convite e da recuperação de senha, SEM banco: o roteador de auth REAL em
// porta efêmera, com um serviço `AccountSecurityService` falso injetado (só os métodos que as rotas chamam). Cobre:
//   T-09 · CA-08 · a resposta `202` do pedido sai ANTES da consulta e do envio (sem cronômetro: barreira).
//   T-10 · CA-08 · a falha depois da resposta vira uma linha de log sem dado pessoal (sem e-mail nem mensagem do erro).
//   T-11 · CA-09 · o limite por IP separa pessoas atrás do balanceador e ignora a entrada forjada (login, pedido e conclusão).
//   T-12 · CA-09 · em produção com o envio ligado, zero saltos confiáveis recusa o boot.
//   T-13 · CA-10 · falha do servidor responde 503 `account_security_unavailable` e o mesmo link continua valendo.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "b-senha-convite-porta-publica-secret-with-32-chars";
process.env.JWT_EXPIRES_IN = "15m";
// Um salto confiável: o endereço real é o que o balanceador acrescenta por último ao X-Forwarded-For.
process.env.BILLING_WEBHOOK_TRUSTED_PROXY_HOPS = "1";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://sem-conexao:sem-conexao@127.0.0.1:1/sem_conexao";

const EMAIL = "pessoa@example.test";
const PASSWORD = "SenhaNova!2026-Aa";
const TENANT_ID = "10000000-0000-4000-8000-000000000001";

type RecoveryPair = { readonly tenantId: string; readonly userId: string };
type FakeService = {
  isDeliveryAvailable: () => boolean;
  requestPasswordRecovery: (tenantId: string, email: string) => Promise<void>;
  requestPasswordRecoveryByEmail: (email: string, listCandidates: (email: string) => Promise<readonly RecoveryPair[]>) => Promise<void>;
  completePasswordRecovery: (token: string, password: string) => Promise<{ revokedSessions: number }>;
};

type AppOptions = {
  isDeliveryAvailable?: () => boolean;
  requestPasswordRecovery?: (tenantId: string, email: string) => Promise<void>;
  completePasswordRecovery?: (token: string, password: string) => Promise<{ revokedSessions: number }>;
  trustedProxyHops?: number;
};

async function startApp(options: AppOptions = {}) {
  const [{ default: express }, { createAuthRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
  ]);
  const logLines: string[] = [];
  const service: FakeService = {
    isDeliveryAvailable: options.isDeliveryAvailable ?? (() => false),
    requestPasswordRecovery: options.requestPasswordRecovery ?? (async () => undefined),
    requestPasswordRecoveryByEmail: async () => undefined,
    completePasswordRecovery: options.completePasswordRecovery ?? (async () => ({ revokedSessions: 0 })),
  };
  const app = express();
  app.use((request, _response, next) => {
    (request as unknown as { log?: { error: (msg: string) => void } }).log = { error: (msg) => logLines.push(msg) };
    next();
  });
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getAccountSecurityService: async () => service as never,
    ...(options.trustedProxyHops !== undefined ? { trustedProxyHops: options.trustedProxyHops } : {}),
  }));
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth`;
  return {
    post: async (path: string, body: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
    logLines: () => logLines,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const until = async (ready: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !ready(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(ready(), "o trabalho em segundo plano terminou");
};

test("T-09 resposta sai antes da consulta e do envio", async () => {
  let release!: () => void;
  let released = false;
  const gate = new Promise<void>((resolve) => { release = () => { released = true; resolve(); }; });
  const app = await startApp({
    isDeliveryAvailable: () => true,
    // A consulta e a gravação ficam presas até a barreira soltar.
    requestPasswordRecovery: async () => { await gate; },
  });
  try {
    const response = await app.post("/password-recovery/request", { tenantId: TENANT_ID, email: EMAIL });
    assert.equal(response.status, 202);
    assert.equal(released, false, "o 202 tem de sair com a consulta e o envio ainda presos");
  } finally {
    release();
    await app.close();
  }
});

test("T-10 falha depois da resposta vira log sem dado pessoal", async () => {
  const app = await startApp({
    isDeliveryAvailable: () => true,
    requestPasswordRecovery: async () => { throw new Error("mensagem-interna-que-nao-pode-vazar"); },
  });
  try {
    const response = await app.post("/password-recovery/request", { tenantId: TENANT_ID, email: EMAIL });
    assert.equal(response.status, 202);
    await until(() => app.logLines().length === 1);
    assert.deepEqual(app.logLines(), ["password_recovery_request_failed"]);
    const serialized = JSON.stringify(app.logLines());
    assert.equal(serialized.includes(EMAIL), false, "o log não pode trazer o e-mail");
    assert.equal(serialized.includes("mensagem-interna-que-nao-pode-vazar"), false, "o log não pode trazer a mensagem do erro");
  } finally {
    await app.close();
  }
});

test("T-11 limite por IP separa pessoas atras do balanceador e ignora entrada forjada", async () => {
  const app = await startApp({ trustedProxyHops: 1 });
  try {
    // --- pedido de recuperação: balde de 5/h por endereço real ---
    const pedido = (xff: string) => app.post("/password-recovery/request", { email: EMAIL }, { "x-forwarded-for": xff });
    const pedidosA: number[] = [];
    for (let i = 0; i < 6; i += 1) pedidosA.push((await pedido(`203.0.113.${i}, 10.0.0.1`)).status);
    assert.deepEqual(pedidosA, [202, 202, 202, 202, 202, 429], "a 6ª estoura o balde do endereço 10.0.0.1 (o da esquerda é forjado e não separa)");
    assert.equal((await pedido("203.0.113.9, 10.0.0.2")).status, 202, "outra pessoa atrás do balanceador tem o próprio balde");

    // --- conclusão da recuperação: balde de 20 por endereço real ---
    const conclui = (xff: string) => app.post("/password-recovery/complete", { token: "a.b.c", password: PASSWORD }, { "x-forwarded-for": xff });
    const conclusoes: number[] = [];
    for (let i = 0; i < 21; i += 1) conclusoes.push((await conclui(`203.0.113.${i}, 10.0.1.1`)).status);
    assert.deepEqual(conclusoes, [...Array<number>(20).fill(200), 429], "a 21ª conclusão estoura o balde de 10.0.1.1");
    assert.equal((await conclui("203.0.113.9, 10.0.1.2")).status, 200, "outra pessoa tem o próprio balde na conclusão");

    // --- login: balde de 30 por endereço real, cobrado antes do trabalho (corpo vazio já consume) ---
    const login = (xff: string) => app.post("/login", {}, { "x-forwarded-for": xff });
    const logins: number[] = [];
    for (let i = 0; i < 31; i += 1) logins.push((await login(`203.0.113.${i}, 10.0.2.1`)).status);
    assert.deepEqual(logins, [...Array<number>(30).fill(400), 429], "a 31ª tentativa de login estoura o balde de 10.0.2.1");
    assert.equal((await login("203.0.113.9, 10.0.2.2")).status, 400, "outra pessoa tem o próprio balde no login");
  } finally {
    await app.close();
  }
});

test("T-12 envio ligado em producao sem saltos recusa o boot", async () => {
  const { envSchema } = await import("../src/config/env.js");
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
  const SES = {
    EMAIL_DELIVERY_PROVIDER: "ses",
    EMAIL_SES_REGION: "sa-east-1",
    EMAIL_FROM_ADDRESS: "nao-responda@exemplo.com.br",
    EMAIL_LINK_BASE_URL: "https://erp.exemplo.com.br",
  };

  const semSaltos = envSchema.safeParse({ ...PROD_BASE, ...SES, BILLING_WEBHOOK_TRUSTED_PROXY_HOPS: "0" });
  assert.equal(semSaltos.success, false, "produção + ses + 0 saltos tem de recusar o boot");
  if (!semSaltos.success) {
    const mine = semSaltos.error.issues.filter((issue) => issue.path[0] === "BILLING_WEBHOOK_TRUSTED_PROXY_HOPS");
    assert.equal(mine.length, 1, JSON.stringify(semSaltos.error.issues));
    assert.ok(mine[0]!.message.includes("BILLING_WEBHOOK_TRUSTED_PROXY_HOPS"));
  }

  const comUmSalto = envSchema.safeParse({ ...PROD_BASE, ...SES, BILLING_WEBHOOK_TRUSTED_PROXY_HOPS: "1" });
  assert.equal(comUmSalto.success, true, JSON.stringify(comUmSalto.success ? null : comUmSalto.error.issues));

  const emailDesligado = envSchema.safeParse({ ...PROD_BASE, BILLING_WEBHOOK_TRUSTED_PROXY_HOPS: "0" });
  assert.equal(emailDesligado.success, true, "sem ses, zero saltos não recusa o boot");
});

test("T-13 falha do servidor responde 503 e o link continua valendo", async () => {
  let failing = true;
  const app = await startApp({
    completePasswordRecovery: async () => {
      if (failing) throw new Error("banco fora");
      return { revokedSessions: 0 };
    },
  });
  try {
    const first = await app.post("/password-recovery/complete", { token: "a.b.c", password: PASSWORD });
    assert.equal(first.status, 503);
    assert.equal(first.body.error?.reason, "account_security_unavailable");
    assert.equal(first.body.error?.code, "SERVICE_UNAVAILABLE");

    // A falha não descarta o link: quando o servidor volta, o mesmo token conclui.
    failing = false;
    const second = await app.post("/password-recovery/complete", { token: "a.b.c", password: PASSWORD });
    assert.equal(second.status, 200);
    assert.equal(second.body.data?.password_changed, true);
  } finally {
    await app.close();
  }
});
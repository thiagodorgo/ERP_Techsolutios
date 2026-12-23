import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

// -----------------------------------------------------------------------------------------------
// B-LEG-M11-05F (Emenda 4, E4-2/E4-3/E4-5 + E3-2a.2) — a raiz de segredo da segurança de conta.
//
// O crypto exige 32+ caracteres em TODA derivação e NÃO muda. Quem muda é a configuração:
//   - em produção (`NODE_ENV === "production"`, a mesma fronteira dos demais gates) a raiz curta
//     RECUSA a subida, e a mensagem não ecoa o valor;
//   - fora de produção a raiz curta é esticada por SHA-256 no ponto ÚNICO de leitura, para dev e CI
//     seguirem funcionando sem afrouxar o crypto.
// Mutações que estes casos prendem: M-E4-2 (tirar o portão) e M-E4-3 (esticar também em produção).
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

const PROD_OK = {
  NODE_ENV: "production",
  JWT_SECRET: "a-real-production-secret-with-32-plus-chars",
  JWT_REFRESH_SECRET: "a-real-production-refresh-secret",
  CORS_ORIGIN: "https://app.exemplo.com",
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
};

test("E4-2 — produção com raiz de 31 caracteres não sobe, e a mensagem não ecoa o valor", async () => {
  const { envSchema } = await import("../src/config/env.js");
  const curta = "p".repeat(31);

  const result = envSchema.safeParse({ ...PROD_OK, JWT_SECRET: curta });

  assert.equal(result.success, false, "produção com raiz de 31 caracteres precisa ser recusada");
  if (!result.success) {
    const doJwt = result.error.issues.filter((issue) => issue.path.includes("JWT_SECRET"));
    assert.ok(doJwt.length > 0, "a recusa precisa apontar JWT_SECRET");
    assert.ok(
      doJwt.some((issue) => issue.message.includes("32")),
      `a mensagem precisa dizer o mínimo de 32, veio: ${doJwt.map((issue) => issue.message).join(" | ")}`,
    );
    assert.equal(
      JSON.stringify(result.error.issues).includes(curta),
      false,
      "a mensagem de recusa não pode ecoar o valor do segredo",
    );
  }
});

test("E4-2 — produção com raiz de 32 caracteres sobe", async () => {
  const { envSchema } = await import("../src/config/env.js");

  const result = envSchema.safeParse({ ...PROD_OK, JWT_SECRET: "p".repeat(32) });

  assert.equal(
    result.success,
    true,
    result.success ? "" : `esperava ACEITAR 32 caracteres, rejeitou em: ${result.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
  );
});

test("E4-3 — fora de produção a raiz curta é esticada por SHA-256, sem tocar o crypto", async () => {
  const { env, getAccountSecurityRootSecret } = await import("../src/config/env.js");

  const raiz = getAccountSecurityRootSecret();

  assert.notEqual(env.NODE_ENV, "production");
  assert.equal(env.JWT_SECRET.length < 32, true, "o caso precisa partir de uma raiz curta");
  assert.equal(raiz.length, 64);
  assert.equal(raiz, createHash("sha256").update(`dev-only-stretch:${env.JWT_SECRET}`).digest("hex"));
});

test("E4-3/E4-5 — em produção NÃO há esticamento: a raiz é a que o portão deixou subir", async () => {
  const { env, getAccountSecurityRootSecret } = await import("../src/config/env.js");
  const anterior = { nodeEnv: env.NODE_ENV, jwt: env.JWT_SECRET };

  try {
    // O portão de subida recusa produção com raiz curta, então o ramo de produção da função é
    // exercido na própria configuração resolvida: nenhuma derivação pode esticar em produção.
    env.NODE_ENV = "production";
    env.JWT_SECRET = "dev-only-change-me";

    assert.equal(getAccountSecurityRootSecret(), "dev-only-change-me");
  } finally {
    env.NODE_ENV = anterior.nodeEnv;
    env.JWT_SECRET = anterior.jwt;
  }
});

test("E3-2a.2 — o padrão de dev e o `.env.example` têm 32+ caracteres com prefixo dev-only-", () => {
  const semJwt: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test" };
  delete semJwt.JWT_SECRET;

  const filho = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", "import('./src/config/env.ts').then(m=>console.log(m.env.JWT_SECRET))"],
    { cwd: process.cwd(), encoding: "utf8", env: semJwt },
  );

  assert.equal(filho.status, 0, filho.stderr);
  const padrao = filho.stdout.trim();
  assert.equal(padrao.length >= 32, true, `o padrão de dev precisa ter 32+ caracteres, veio ${padrao.length}`);
  assert.equal(padrao.startsWith("dev-only-"), true, "o padrão de dev continua sendo valor de exemplo");

  const exemplo = readFileSync(".env.example", "utf8");
  const linha = /^JWT_SECRET="([^"]+)"$/m.exec(exemplo);
  assert.ok(linha, "o `.env.example` precisa declarar JWT_SECRET");
  assert.equal(linha[1].length >= 32, true, `o exemplo precisa ter 32+ caracteres, veio ${linha[1].length}`);
  assert.equal(linha[1].startsWith("dev-only-"), true, "o exemplo continua sendo valor de dev");
});

// O aviso de subida é do CONSUMIDOR da raiz: o `env.ts` é importado pelo logger e não pode escrever
// (guarda G3 de sec-log-sanitiza). Os dois casos prendem o aviso e o contraste da raiz longa.
function subirComRaiz(raiz: string): ReturnType<typeof spawnSync> {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", "import('./src/modules/auth/auth-runtime.ts').then(m=>m.getAccountSecurityService())"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        LOG_LEVEL: "warn",
        CORE_SAAS_PERSISTENCE: "prisma",
        JWT_SECRET: raiz,
        DATABASE_URL: "postgresql://erp:erp@db.interno.exemplo.com:5432/erp?schema=public",
      },
    },
  );
}

test("E4-3 — a subida com raiz curta avisa pelo logger, sem ecoar o valor", () => {
  const raiz = "dev-only-change-me";

  const filho = subirComRaiz(raiz);

  assert.equal(filho.status, 0, `${filho.stdout}\n${filho.stderr}`);
  assert.match(filho.stdout, /esticada por SHA-256/);
  assert.equal(filho.stdout.includes(raiz), false, "o aviso não pode ecoar o valor do segredo");
  assert.equal(filho.stderr.includes(raiz), false, "o aviso não pode ecoar o valor do segredo");
});

test("E4-3 — a subida com raiz de 32+ caracteres não estica nem avisa", () => {
  const filho = subirComRaiz("d".repeat(32));

  assert.equal(filho.status, 0, `${filho.stdout}\n${filho.stderr}`);
  assert.equal(/esticada por SHA-256/.test(filho.stdout), false, "raiz longa não pode avisar esticamento");
});

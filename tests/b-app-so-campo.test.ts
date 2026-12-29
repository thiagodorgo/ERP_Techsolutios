import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;
delete process.env.MOBILE_APP_ADMIN_ENTRY;

import { abrirArnesDoGate, TODOS_OS_MODULOS, type ArnesDoGate } from "./helpers/san3-18-gate.js";

// B-APP-SO-CAMPO (plano-F1 + emenda F1-E1) — o app é do técnico de campo. O bootstrap segue 200 para todos
// e publica `access.channel.mobile_app`; o administrador depende de `MOBILE_APP_ADMIN_ENTRY`.
const DENTRO = { allowed: true, reason: null };
const FORA = { allowed: false, reason: "web_only" };
const CHAVE = "mobile:tow:access";
const DE_CAMPO = ["field_technician", "technician"];
const ADMINISTRADORES = ["tenant_admin", "platform_admin", "super_admin"];
const DA_WEB = [
  "manager",
  "operator",
  "field_dispatcher",
  "finance",
  "inventory",
  "auditor",
  "support",
  "viewer",
  "legacy_yard_operator",
];

let arnes: ArnesDoGate;

before(async () => {
  arnes = await abrirArnesDoGate();
});

after(async () => {
  await arnes?.fechar();
});

async function chamarComo(papeis: readonly string[], method: string, path: string, body?: unknown) {
  const organizacao = arnes.criarOrganizacao(TODOS_OS_MODULOS, `so-campo ${papeis.join("+")}`);
  const usuario = arnes.criarUsuario(organizacao.id, papeis);
  const token = await arnes.token({
    tenantId: organizacao.id,
    userId: usuario.id,
    email: usuario.email,
    roles: papeis,
  });
  return arnes.chamar(method, path, { token, body });
}

async function canalDoApp(papeis: readonly string[]) {
  const resposta = await chamarComo(papeis, "GET", "/api/v1/mobile/bootstrap");
  assert.equal(resposta.status, 200, `${papeis.join("+")}: bootstrap → ${resposta.status} ${resposta.reason}`);
  return resposta.body.data.access.channel.mobile_app;
}

test("T1-1 — só o campo (e, aqui fora de produção, o administrador) entra no app; todos recebem 200", async () => {
  // papel de plataforma não nasce por fluxo de organização: coberto pela função pura em T1-1b
  for (const papel of [...DE_CAMPO, "tenant_admin"]) {
    assert.deepEqual(await canalDoApp([papel]), DENTRO, papel);
  }
  for (const papel of DA_WEB) {
    assert.deepEqual(await canalDoApp([papel]), FORA, papel);
  }
  assert.deepEqual(await canalDoApp(["manager", "field_technician"]), DENTRO, "perfil misto");
});

test("T1-1b — a chave sozinha não põe ninguém dentro e o perfil sem a chave fica fora", async () => {
  const { resolveMobileAppChannel } = await import("../src/modules/mobile/mobile-access.js");
  for (const papel of DA_WEB) {
    assert.deepEqual(resolveMobileAppChannel([CHAVE], { roles: [papel], adminEntry: true }), FORA, papel);
  }
  for (const papel of [...DE_CAMPO, ...ADMINISTRADORES]) {
    assert.deepEqual(resolveMobileAppChannel([], { roles: [papel], adminEntry: true }), FORA, `${papel} negado`);
  }
});

test("T1-2 — o administrador depende só de adminEntry; o campo não depende dele", async () => {
  const { resolveMobileAppChannel } = await import("../src/modules/mobile/mobile-access.js");
  for (const papel of ADMINISTRADORES) {
    assert.deepEqual(resolveMobileAppChannel([CHAVE], { roles: [papel], adminEntry: true }), DENTRO, papel);
    assert.deepEqual(resolveMobileAppChannel([CHAVE], { roles: [papel], adminEntry: false }), FORA, papel);
  }
  for (const papel of DE_CAMPO) {
    assert.deepEqual(resolveMobileAppChannel([CHAVE], { roles: [papel], adminEntry: false }), DENTRO, papel);
  }
});

test("T1-3 — a web segue usando as rotas /mobile de vistoria com perfis que não entram no app", async () => {
  for (const papel of ["manager", "operator"]) {
    const resposta = await chamarComo([papel], "GET", "/api/v1/mobile/checklists/available");
    assert.equal(resposta.status, 200, `${papel}: ${resposta.status} ${resposta.reason}`);
  }
});

test("T1-7 — MOBILE_APP_ADMIN_ENTRY: exceção do administrador só fora de produção", async () => {
  const { envSchema, resolveMobileAppAdminEntry } = await import("../src/config/env.js");
  assert.equal(resolveMobileAppAdminEntry("true", "production"), false);
  assert.equal(resolveMobileAppAdminEntry("false", "production"), false);
  assert.equal(resolveMobileAppAdminEntry(undefined, "production"), false);
  assert.equal(resolveMobileAppAdminEntry("true", "development"), true);
  assert.equal(resolveMobileAppAdminEntry("false", "development"), false);
  assert.equal(resolveMobileAppAdminEntry(undefined, "development"), true);

  assert.equal(envSchema.parse({ MOBILE_APP_ADMIN_ENTRY: "false" }).MOBILE_APP_ADMIN_ENTRY, "false");
  assert.equal(envSchema.parse({ MOBILE_APP_ADMIN_ENTRY: "" }).MOBILE_APP_ADMIN_ENTRY, undefined);
  assert.throws(() => envSchema.parse({ MOBILE_APP_ADMIN_ENTRY: "talvez" }), "valor estranho recusa o boot");
  const producao = envSchema.safeParse({ NODE_ENV: "production", MOBILE_APP_ADMIN_ENTRY: "true" });
  assert.equal(producao.success, false, "administrador em produção recusa a subida");
  assert.ok(
    producao.success === false && producao.error.issues.some((issue) => issue.path.join(".") === "MOBILE_APP_ADMIN_ENTRY"),
    "o gate G-APP-ADMIN-ENTRY aponta a chave certa",
  );
});

test("T1-8 — o bootstrap usa a configuração do servidor: desligada, o administrador não entra", async () => {
  const { env } = await import("../src/config/env.js");
  const antes = env.MOBILE_APP_ADMIN_ENTRY;
  try {
    env.MOBILE_APP_ADMIN_ENTRY = false;
    assert.deepEqual(await canalDoApp(["tenant_admin"]), FORA);
    assert.deepEqual(await canalDoApp(["field_technician"]), DENTRO, "o campo não depende dela");
    env.MOBILE_APP_ADMIN_ENTRY = true;
    assert.deepEqual(await canalDoApp(["tenant_admin"]), DENTRO);
  } finally {
    env.MOBILE_APP_ADMIN_ENTRY = antes;
  }
});

test("T1-9 — o compose de publicação repassa a configuração à api, desligada por padrão", () => {
  const compose = readFileSync(new URL("../docker-compose.prod.yml", import.meta.url), "utf8");
  const api = compose.slice(compose.indexOf("\n  api:"));
  assert.match(api.slice(0, api.indexOf("ports:")), /^ {6}MOBILE_APP_ADMIN_ENTRY:\r?$/m);
});

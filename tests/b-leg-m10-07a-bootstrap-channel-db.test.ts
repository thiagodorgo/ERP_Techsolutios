import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  portador,
  type Sessao,
} from "./helpers/users-seg-desativado-sessao.js";

// O primeiro administrador exige uma base própria, sem outros administradores.
// Reproduz o provisionamento de SAN3-09 sem depender de seed ou de outra suíte.
async function prepararBanco(t: TestContext, connectionString: string) {
  const admin = createPrismaClient(connectionString);
  const nome = `m1007_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${nome}" TEMPLATE template0`);
  } catch (error) {
    await admin.$disconnect();
    throw error;
  }
  t.after(async () => {
    try {
      await admin.$executeRawUnsafe(`DROP DATABASE "${nome}"`);
    } finally {
      await admin.$disconnect();
    }
  });

  const url = new URL(connectionString);
  url.pathname = nome;
  process.env.DATABASE_URL = url.toString();
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  const options = { stdio: "pipe" as const, timeout: 300_000 };
  execFileSync(process.execPath, [cli, "migrate", "deploy"], options);
  execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], options);
  return url.toString();
}

type Bootstrap = {
  tenant: { id: string };
  access: { channel: { mobile_app: { allowed: boolean; reason: string | null } } };
};

test("T-07A-PLAT-db · bootstrap registra o resultado do contexto de plataforma", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "T-07A-PLAT-db exige PostgreSQL migrado");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= randomUUID() + randomUUID();
  process.env.JWT_EXPIRES_IN = "15m";

  const banco = await prepararBanco(t, connectionString);
  const h = await montarSessaoReal(banco);
  try {
    const [papel] = await h.client.$queryRaw<Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(papel, { rolname: h.role.roleName, rolsuper: false, rolbypassrls: false });
    const { verifyAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
    const { prisma } = await import("../src/database/prisma.js");
    assert.equal(prisma, h.client);

    async function bootstrap(session: Sessao, tenantId: string) {
      const claims = await verifyAccessToken(session.accessToken);
      assert.equal(claims.sid, session.sessionId);
      assert.equal(claims.tenant_id, tenantId);
      return requestJson(h.baseUrl, "/api/v1/mobile/bootstrap", {
        headers: portador(session.accessToken),
      });
    }

    const org = await novaOrganizacao(h, "m1007", { roleKey: "operator" });
    const controle = await bootstrap(await entrar(h, org), org.tenantId);
    assert.equal(controle.status, 200);
    const data = controle.body.data as Bootstrap;
    assert.equal(data.tenant.id, org.tenantId);
    assert.deepEqual(data.access.channel.mobile_app, { allowed: false, reason: "web_only" });

    const { bootstrapPlatformAdmin, PLATFORM_TENANT_SLUG } = await import("../scripts/bootstrap-platform-admin.js");
    const credenciais = {
      email: `${randomUUID()}@example.test`,
      password: `Aa!1${randomUUID()}`,
      name: "Administrador de teste",
      resetPassword: false,
    };
    const plataforma = await bootstrapPlatformAdmin(h.admin, credenciais);
    assert.ok(plataforma.tenantCreated && plataforma.tenantId);
    h.tenantIds.push(plataforma.tenantId);
    const sistema = await h.admin.tenant.findUniqueOrThrow({ where: { slug: PLATFORM_TENANT_SLUG } });
    assert.equal(sistema.id, plataforma.tenantId);
    const sessao = await entrar(h, { ...credenciais, tenantId: sistema.id });
    const resposta = await bootstrap(sessao, sistema.id);
    const codigo = resposta.body.error?.code ?? null;
    t.diagnostic(`organização=${controle.status} plataforma=${resposta.status} código=${codigo}`);
    if (resposta.status >= 400) {
      assert.deepEqual(Object.keys(resposta.body), ["error"], "recusa sem dados de organização");
    }
    assert.equal(resposta.status, 200);
    assert.equal(codigo, null);
    assert.equal(resposta.body.error, undefined);
    const resultado = resposta.body.data as Bootstrap;
    assert.equal(resultado.tenant.id, sistema.id);
    const { env } = await import("../src/config/env.js");
    assert.deepEqual(resultado.access.channel.mobile_app, {
      allowed: env.MOBILE_APP_ADMIN_ENTRY,
      reason: env.MOBILE_APP_ADMIN_ENTRY ? null : "web_only",
    });
  } finally {
    await desmontarSessaoReal(h);
  }
});

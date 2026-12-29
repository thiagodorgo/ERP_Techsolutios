// B-SEG-RECORTE-PATIO (F03) — classificação de serviço fiscal por filial, no PostgreSQL 16 REAL, sob papel
// efêmero NOSUPERUSER NOBYPASSRLS, pelo app inteiro (createApp) e pela fábrica default de produção.
// Regra do dono (PP-SEG-FILIAL-RECURSO, 12/12, "Vê, mas não edita"): quem só tem o pátio A da filial X LÊ as
// classificações de X e as gerais (sem filial), nunca as de Y; CRIAR em X exige a filial X; criar a geral exige a
// organização inteira; a criação recusada não grava nada (403 branch_scope_forbidden — a MESMA resposta para a
// filial alheia e para a filial inexistente do ator restrito). Sem leitor de alcance: 503 scope_reader_unavailable
// antes de qualquer consulta ou escrita, mesmo para ORGANIZATION. Quem tem a filial alcança os pátios dela (leitor
// canônico) e por isso lê também as gerais; só a filial SEM pátio não as ganha. O POST ainda é área FECHADA da trava
// por área: pelo app o restrito recebe 403 area_needs_whole_company antes do portão, e o portão é provado pelo
// serviço da fábrica de produção, no mesmo papel sem bypass. O list() interno — caminho da emissão de nota —
// segue sem recorte.
//
// Subtestes (nomes da R2-RESP para a F03):
//   T-F03-WIRE-DB/default          · app real + fábrica default: 200 a quem alcança (503 sem o leitor da fiação);
//   T-F03-DB/configuration-X-null-Y · GET /fiscal/configuration: X + geral ao pátio A; filial X não ganha a geral;
//   T-F03-DB/create-X-null-403     · trava de área no POST + portão de filial no serviço: recusas e escrita nula;
//   T-F03-DB/no-grant              · sem concessão: nada vê, nada cria;
//   T-F03-NO-READER-DB             · serviço direto sem leitor: 503 nas duas portas, nada muda;
//   T-F03-REG-DB                   · list() interno devolve a organização inteira (emissão não mudou).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

import { assertYardFixturePhase, historicalYardFixture, runHistoricalYardFixture } from "./helpers/yard-branch-f10-drill.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = historicalYardFixture ? connectionString : process.env.ADMIN_DATABASE_URL ?? connectionString;

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json };
type Actor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly email: string;
  readonly authType: "jwt";
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
};

if (!connectionString) {
  test("T-F03-DB requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";
  let fiscalService: any;
  let fiscalPrisma: any;

  const seed = {} as {
    tenantA: string; tenantZ: string; branchX: string; branchY: string; yardA: string; yardNoBranch: string; owner: string;
    soA: Actor; soSemFilial: Actor; daFilialX: Actor; daFilialY: Actor; org: Actor; nada: Actor;
    tokens: Record<"soA" | "soSemFilial" | "daFilialX" | "daFilialY" | "org" | "nada", string>;
    cls: { x: string; y: string; geral: string; other: string };
  };

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  const call = (token: string, method: string, path: string, body?: Json): Promise<Reply> =>
    requestJson(baseUrl, `/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body } : {}) }) as Promise<Reply>;

  test("T-F03-WIRE-DB setup: papel sem bypass, app real no modo prisma, filiais X e Y, pátios, concessões e classificações", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");

    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, fiscalServiceModule, fiscalPrismaModule] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/fiscal/fiscal.service.js"),
      import("../src/modules/fiscal/fiscal-prisma.repository.js"),
    ]);
    fiscalService = fiscalServiceModule;
    fiscalPrisma = fiscalPrismaModule;
    fiscalServiceModule.resetFiscalRuntimeForTests();
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    seed.tenantA = randomUUID();
    seed.tenantZ = randomUUID();
    await admin.$executeRawUnsafe(
      "INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6)",
      seed.tenantA, `Fiscal F03 A ${tag}`, `f03-a-${tag}`,
      seed.tenantZ, `Fiscal F03 Z ${tag}`, `f03-z-${tag}`,
    );
    const branch = (name: string) =>
      (admin.$queryRawUnsafe("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$3) RETURNING id::text", seed.tenantA, `Filial ${name}`, `f03${name}${tag}`) as Promise<Array<{ id: string }>>).then((rows) => rows[0]!.id);
    seed.branchX = await branch("X");
    seed.branchY = await branch("Y");
    seed.yardA = (await admin.yard.create({ data: { tenant_id: seed.tenantA, branch_id: seed.branchX, name: "Pátio A", address: "Rua F03, 1" } })).id;
    seed.yardNoBranch = historicalYardFixture
      ? (await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, name, address)
        VALUES (${seed.tenantA}::uuid, 'Pátio sem filial', 'Rua F03, 2') RETURNING id
      `)[0]!.id
      : (await admin.yard.create({ data: {
        tenant_id: seed.tenantA, branch_id: await branch("SEM-CLASSIFICACOES"),
        name: "Pátio de filial sem classificações", address: "Rua F03, 2",
      } })).id;

    const newUser = async (label: string) => {
      const email = `f03-${label}-${tag}@example.test`;
      const user = await admin.user.create({ data: { tenant_id: seed.tenantA, name: `Fiscal ${label}`, email } });
      return { tenantId: seed.tenantA, userId: user.id, email, authType: "jwt" as const, roles: ["manager"], permissions: ["fiscal_documents:read", "fiscal_config:manage"] } satisfies Actor;
    };
    seed.owner = (await newUser("dono")).userId;
    seed.soA = await newUser("so-a");
    seed.soSemFilial = await newUser("so-sem-filial");
    seed.daFilialX = await newUser("da-filial-x");
    seed.daFilialY = await newUser("da-filial-y");
    seed.org = await newUser("org");
    seed.nada = await newUser("nada");

    const scopeOf = (actor: Actor, scopeType: "ORGANIZATION" | "BRANCH" | "YARD", branchId: string | null, yardId: string | null) =>
      admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,branch_id,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6::uuid,$6::uuid)",
        actor.tenantId, actor.userId, scopeType, branchId, yardId, seed.owner,
      );
    await scopeOf(seed.soA, "YARD", null, seed.yardA);
    await scopeOf(seed.soSemFilial, "YARD", null, seed.yardNoBranch);
    await scopeOf(seed.daFilialX, "BRANCH", seed.branchX, null);
    await scopeOf(seed.daFilialY, "BRANCH", seed.branchY, null);
    await scopeOf(seed.org, "ORGANIZATION", null, null);

    // Autorização persistida real das rotas (molde b-seg-rotas-fiscal-config-patio-db): papel da organização +
    // concessão individual das duas chaves para TODO ator — o 403 daqui é de alcance, nunca de permissão ausente.
    const [{ id: roleId }] = (await admin.$queryRawUnsafe(
      "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'manager', 'Gestor F03', 'tenant') RETURNING id",
      seed.tenantA,
    )) as Array<{ id: string }>;
    const permissionRows = (await admin.$queryRawUnsafe(
      "SELECT id, key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key",
      ["fiscal_config:manage", "fiscal_documents:read"],
    )) as Array<{ id: string; key: string }>;
    assert.deepEqual(permissionRows.map((row) => row.key), ["fiscal_config:manage", "fiscal_documents:read"], "as 2 chaves das rotas existem no banco");
    const permissionId = (key: string) => permissionRows.find((row) => row.key === key)!.id;
    for (const actor of [seed.soA, seed.soSemFilial, seed.daFilialX, seed.daFilialY, seed.org, seed.nada]) {
      await admin.userRoleAssignment.create({ data: { tenant_id: seed.tenantA, user_id: actor.userId, role_id: roleId } });
      for (const key of ["fiscal_config:manage", "fiscal_documents:read"] as const) {
        await admin.$executeRawUnsafe(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', $4::timestamptz, 'Concessão do teste B-SEG-RECORTE F03', $5::uuid, $5::uuid)`,
          seed.tenantA, actor.userId, permissionId(key), new Date(Date.now() + 86_400_000), seed.owner,
        );
      }
    }
    seed.tokens = {
      soA: await signAccessToken({ user_id: seed.soA.userId, tenant_id: seed.soA.tenantId, email: seed.soA.email, roles: ["manager"] }),
      soSemFilial: await signAccessToken({ user_id: seed.soSemFilial.userId, tenant_id: seed.soSemFilial.tenantId, email: seed.soSemFilial.email, roles: ["manager"] }),
      daFilialX: await signAccessToken({ user_id: seed.daFilialX.userId, tenant_id: seed.daFilialX.tenantId, email: seed.daFilialX.email, roles: ["manager"] }),
      daFilialY: await signAccessToken({ user_id: seed.daFilialY.userId, tenant_id: seed.daFilialY.tenantId, email: seed.daFilialY.email, roles: ["manager"] }),
      org: await signAccessToken({ user_id: seed.org.userId, tenant_id: seed.org.tenantId, email: seed.org.email, roles: ["manager"] }),
      nada: await signAccessToken({ user_id: seed.nada.userId, tenant_id: seed.nada.tenantId, email: seed.nada.email, roles: ["manager"] }),
    };

    const classification = (tenantId: string, branchId: string | null, serviceCode: string) =>
      (admin.$queryRawUnsafe(
        "INSERT INTO fiscal_service_classifications (tenant_id,branch_id,service_code,description,is_withheld,is_cte,status,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4,false,false,'DRAFT',$5::uuid,$5::uuid) RETURNING id::text",
        tenantId, branchId, serviceCode, `Serviço ${serviceCode}`, seed.owner,
      ) as Promise<Array<{ id: string }>>).then((rows) => rows[0]!.id);
    seed.cls = {
      x: await classification(seed.tenantA, seed.branchX, "REM-X"),
      y: await classification(seed.tenantA, seed.branchY, "REM-Y"),
      geral: await classification(seed.tenantA, null, "REM-GERAL"),
      other: await classification(seed.tenantZ, null, "REM-OUTRA"),
    };
  });

  test("T-F03-WIRE-DB/default: a fábrica de produção liga o leitor de alcance e responde 200 a quem alcança", async () => {
    const reply = await call(seed.tokens.soA, "GET", "/fiscal/configuration");
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  });

  const configCodes = async (token: string): Promise<string[]> => {
    const reply = await call(token, "GET", "/fiscal/configuration");
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return (reply.body.data.serviceClassifications as Json[]).map((item) => item.serviceCode as string).sort();
  };

  test("T-F03-DB/configuration-X-null-Y: pátio A vê X e a geral, nunca Y nem outra organização; quem tem filial com pátio lê a geral, filial sem pátio não; organização vê tudo", async () => {
    assert.deepEqual(await configCodes(seed.tokens.soA), ["REM-GERAL", "REM-X"], "pátio A (filial X) lê X e as gerais");
    assert.deepEqual(await configCodes(seed.tokens.soSemFilial), ["REM-GERAL"], "pátio sem filial lê só as gerais");
    assert.deepEqual(await configCodes(seed.tokens.daFilialX), ["REM-GERAL", "REM-X"], "filial X alcança o pátio A: lê X e as gerais, nunca Y");
    assert.deepEqual(await configCodes(seed.tokens.daFilialY), ["REM-Y"], "filial sem pátio não ganha as gerais");
    assert.deepEqual(await configCodes(seed.tokens.org), ["REM-GERAL", "REM-X", "REM-Y"], "organização inteira vê tudo da própria organização, nunca a de outra");
  });

  /** Estado gravado das duas organizações: linhas inteiras das classificações e contagem da trilha. */
  async function snapshot(): Promise<unknown> {
    const tenants = [seed.tenantA, seed.tenantZ];
    return {
      classifications: await admin.$queryRawUnsafe("SELECT to_jsonb(f) AS row FROM fiscal_service_classifications f WHERE tenant_id = ANY($1::uuid[]) ORDER BY id", tenants),
      audit: await admin.$queryRawUnsafe("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = ANY($1::uuid[])", tenants),
    };
  }

  const newClassification = (branchId?: string) => ({
    service_code: `NOVA-${randomUUID().slice(0, 8)}`,
    description: "Classificação F03",
    effective_from: "2026-01-01",
    ...(branchId ? { branch_id: branchId } : { all_branches: true }),
  });

  test("F19 valida os cinco critérios na rota e mantém cadastros e auditoria intactos", async () => {
    const classification = newClassification();
    const rule = {
      scopeType: "YARD", yardId: seed.yardA, taxLevel: "MUNICIPAL", taxCode: "ISS",
      ratePercent: "5", regime: "1", source: "Lei municipal", effectiveFrom: "2026-01-01",
    };
    const issuer = {
      scopeType: "TENANT", issuerDocument: "12345678000190", issuerMunicipalityCode: "3550308",
      credentialSecretRef: "secret://fiscal/test", effectiveFrom: "2026-01-01",
    };
    const fiscalRows = async () => ({
      existing: await snapshot(),
      rules: await admin.fiscalTaxRule.count({ where: { tenant_id: seed.tenantA } }),
      issuers: await admin.tenantFiscalSetting.count({ where: { tenant_id: seed.tenantA } }),
    });
    const before = await fiscalRows();
    for (const [path, body, reason] of [
      ["service-classifications", { ...classification, effective_from: undefined }, "fiscal_vigency_required"],
      ["service-classifications", { ...classification, all_branches: undefined }, "fiscal_scope_required"],
      ["tax-rules", { ...rule, effectiveFrom: undefined }, "fiscal_vigency_required"],
      ["tax-rules", { ...rule, source: undefined }, "fiscal_source_required"],
      ["issuer-settings", { ...issuer, effectiveFrom: undefined }, "fiscal_vigency_required"],
    ] as const) {
      const reply = await call(seed.tokens.org, "POST", `/fiscal/${path}`, body);
      assert.deepEqual([reply.status, reply.body.error?.reason], [422, reason], path);
      assert.deepEqual(await fiscalRows(), before, path);
    }
  });

  /** A trava por área (POST ainda FECHADO para quem não vê a empresa inteira): recusa no app, antes do portão. */
  async function assertAreaClosedWithoutWrite(token: string, body: Json, label: string): Promise<void> {
    const before = await snapshot();
    const reply = await call(token, "POST", "/fiscal/service-classifications", body);
    assert.equal(reply.status, 403, `${label}: ${JSON.stringify(reply.body)}`);
    assert.equal(reply.body.error.reason, "area_needs_whole_company", label);
    assert.deepEqual(await snapshot(), before, `${label}: nada gravado`);
  }

  /** O portão de filial, pelo serviço da fábrica de produção ligado ao papel sem bypass. */
  async function assertForbiddenWithoutWrite(actor: Actor, body: Json, label: string): Promise<Record<string, unknown>> {
    const before = await snapshot();
    let refusal: Record<string, unknown> = {};
    await assert.rejects(fiscalService.buildPrismaFiscalService(role.client).createServiceClassification(actor, body), (error: any) => {
      refusal = { statusCode: error.statusCode, code: error.code, reason: error.reason, message: error.message };
      return error.statusCode === 403 && error.reason === "branch_scope_forbidden";
    }, label);
    assert.deepEqual(await snapshot(), before, `${label}: nada gravado`);
    return refusal;
  }

  test("T-F03-DB/create-X-null-403: pátio A não cria; filial X cria só em X; a geral exige organização; a recusa não grava", async () => {
    for (const actor of ["soA", "soSemFilial", "daFilialX", "nada"] as const) {
      await assertAreaClosedWithoutWrite(seed.tokens[actor], newClassification(seed.branchX), `trava de área, ${actor}`);
    }
    await assertForbiddenWithoutWrite(seed.soA, newClassification(seed.branchX), "pátio A em X (vê, mas não edita)");
    await assertForbiddenWithoutWrite(seed.soA, newClassification(seed.branchY), "pátio A em Y");
    await assertForbiddenWithoutWrite(seed.soA, newClassification(), "pátio A na geral");
    await assertForbiddenWithoutWrite(seed.soSemFilial, newClassification(), "pátio sem filial na geral");
    const alheia = await assertForbiddenWithoutWrite(seed.daFilialX, newClassification(seed.branchY), "filial X em Y");
    const inexistente = await assertForbiddenWithoutWrite(seed.daFilialX, newClassification(randomUUID()), "filial X em filial inexistente");
    assert.deepEqual(inexistente, alheia, "filial inexistente: a MESMA resposta da filial alheia para o restrito");
    await assertForbiddenWithoutWrite(seed.daFilialX, newClassification(), "filial X na geral (sem organização inteira)");
    const propria = await fiscalService.buildPrismaFiscalService(role.client).createServiceClassification(seed.daFilialX, newClassification(seed.branchX));
    assert.equal(propria.branchId, seed.branchX, "filial X cria na própria filial");
    const geralOrg = await call(seed.tokens.org, "POST", "/fiscal/service-classifications", newClassification());
    assert.equal(geralOrg.status, 201, JSON.stringify(geralOrg.body));
    assert.equal(geralOrg.body.data.branchId ?? null, null, "a organização cria a geral, sem filial");
    const yOrg = await call(seed.tokens.org, "POST", "/fiscal/service-classifications", newClassification(seed.branchY));
    assert.equal(yOrg.status, 201, JSON.stringify(yOrg.body));
    assert.equal(yOrg.body.data.branchId, seed.branchY, "a organização cria em qualquer filial");
  });

  test("T-F03-DB/no-grant: sem concessão não vê classificação alguma e não cria nada", async () => {
    assert.deepEqual(await configCodes(seed.tokens.nada), [], "a configuração do ator sem concessão vem sem classificações");
    await assertAreaClosedWithoutWrite(seed.tokens.nada, newClassification(), "sem concessão na geral, pelo app");
    await assertForbiddenWithoutWrite(seed.nada, newClassification(seed.branchX), "sem concessão em X");
    await assertForbiddenWithoutWrite(seed.nada, newClassification(), "sem concessão na geral");
  });

  test("T-F03-NO-READER-DB: sem leitor de alcance, as duas portas respondem 503 antes de consulta ou escrita, mesmo para a organização", async () => {
    const service = new fiscalService.FiscalService(new fiscalPrisma.RlsPrismaFiscalRepository(role.client));
    const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable";
    const before = await snapshot();
    await assert.rejects(service.listConfigurationForActor(seed.org), unavailable);
    await assert.rejects(service.createServiceClassification(seed.org, newClassification(seed.branchX)), unavailable);
    assert.deepEqual(await snapshot(), before, "nada mudou, nem para ORGANIZATION");
  });

  test("T-F03-REG-DB: list() interno — caminho da emissão — devolve a organização inteira ao ator restrito, sem recorte", async () => {
    const service = new fiscalService.FiscalService(new fiscalPrisma.RlsPrismaFiscalRepository(role.client));
    const inteira = await service.list(seed.soA);
    const codes = inteira.serviceClassifications.map((item: Json) => item.serviceCode as string);
    for (const esperado of ["REM-X", "REM-Y", "REM-GERAL"]) {
      assert.ok(codes.includes(esperado), `${esperado} segue no list() que a emissão usa`);
    }
    assert.equal(codes.includes("REM-OUTRA"), false, "a classificação de outra organização nunca sai (RLS de organização intacto)");
  });

  if (!historicalYardFixture) {
    test("F3: preserva o cenário de pátio sem filial no prefixo histórico", async (t) => {
      t.diagnostic(await runHistoricalYardFixture(adminConnectionString!, import.meta.url));
    });
  }
}

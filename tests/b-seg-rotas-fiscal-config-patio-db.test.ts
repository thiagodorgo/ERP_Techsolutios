// B-SEG-ROTAS-ESCOPO-PATIO (F2) — GET /api/v1/fiscal/configuration mostra a regra fiscal YARD só a quem pode gravá-la
// (o MESMO PrismaFiscalYardAuthorizer da escrita, agora em lote), no PostgreSQL 16 REAL, sob papel efêmero
// NOSUPERUSER NOBYPASSRLS.
//
//   T-F01 · ator só do pátio A não recebe a regra YARD do pátio B, e a leitura é igual à de quando a regra de B é apagada;
//   T-F02 · list() segue inteiro para a emissão e para resolveIssuerSetting (regressão da NFS-e);
//   T-F03 · pela rota HTTP, fiação de produção (createDefaultFiscalService): o ator só de A lê a regra de A e não a de B;
//   T-F06 · gestor do grupo por JWT, com marca ativa e sem concessão de escopo, lê as regras YARD de A e de B;
//   T-F07 · leitura igual à escrita: 4 atores × 2 pátios, assertAccess aceita se e só se a regra aparece na leitura;
//   T-F08 · pela rota HTTP com a autorização persistida real: quem grava a regra YARD (fiscal_config:manage, deny vigente
//           de fiscal_documents:read) lê só as regras YARD que pode gravar; sem as duas chaves, 403 nos dois verbos.
//
// Modelo da autorização persistida (papel da própria organização + user_permission_grants pela conexão privilegiada):
// tests/b-seg-recorte-f01-payments-db.test.ts. Semente de grupo e marca de gestor: tests/b-fiscal-grupo-fuso-db.test.ts.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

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
  test("B-SEG-ROTAS-ESCOPO-PATIO · F2 no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";
  let fiscal: any;
  let seeder: any;
  let readService: any;
  let authorizer: any;

  const seed = {} as {
    group: string; managerTenant: string; tenantA: string; tenantZ: string; yardA: string; yardB: string; owner: string;
    soA: Actor; org: Actor; gestor: Actor; nada: Actor; mgrA: Actor; semChaves: Actor;
    tokens: Record<"soA" | "mgrA" | "semChaves", string>;
    ruleA: string; ruleB: string; ruleGroup: string; classification: string; issuer: string;
  };

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  const call = (token: string, method: string, path: string, body?: Json): Promise<Reply> =>
    requestJson(baseUrl, `/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body } : {}) }) as Promise<Reply>;
  const yardRule = (yardId: string) => ({ scopeType: "YARD", yardId, taxLevel: "MUNICIPAL", taxCode: `ISS-${randomUUID().slice(0, 8)}`, ratePercent: "5", regime: "1", effectiveFrom: "2026-01-01", source: "Lei" });
  const yardIdsOf = (configuration: { taxRules: ReadonlyArray<{ scopeType: string; yardId?: string | null }> }) =>
    configuration.taxRules.filter((rule) => rule.scopeType === "YARD").map((rule) => rule.yardId);

  async function tentar(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
      return "ok";
    } catch (error) {
      if (typeof error === "object" && error !== null && "reason" in error) return String((error as { reason?: unknown }).reason);
      throw error;
    }
  }

  /** Apaga a regra YARD de B pela conexão privilegiada e a recria igual (id novo) depois da comparação. */
  async function semARegraDeB<T>(read: () => Promise<T>): Promise<{ com: T; sem: T }> {
    const com = await read();
    await admin.$executeRawUnsafe("DELETE FROM fiscal_tax_rules WHERE id = $1::uuid", seed.ruleB);
    try {
      return { com, sem: await read() };
    } finally {
      seed.ruleB = (await seeder.createTaxRule(seed.org, yardRule(seed.yardB))).id;
    }
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, grupo, pátios A e B e a configuração fiscal semeada", async () => {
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
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, fiscalService, fiscalPrisma, scopeRepo, marksModule, branchScope] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/fiscal/fiscal.service.js"),
      import("../src/modules/fiscal/fiscal-prisma.repository.js"),
      import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
      import("../src/modules/group-panel/group-panel.prisma.js"),
      import("../src/modules/core-saas/access-scope/branch-resource-scope.js"),
    ]);
    fiscal = fiscalService;
    fiscalService.resetFiscalRuntimeForTests();
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const allowGroup = { async assertManager() {} };
    const allowYard = { async assertAccess() {}, async resolveAccessScope() { return { organizationWide: true, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() }; } };
    // Preparação F03 (B-SEG-RECORTE-PATIO): o serviço agora exige leitor de alcance (503 sem ele). O semeador usa
    // leitor de organização inteira (mesmo espírito dos fakes allowGroup/allowYard da semeadura privilegiada); o
    // serviço de leitura julgado recebe os leitores REAIS (escopo + filial dos pátios) no papel sem bypass.
    const allowScopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
    // Semeadura pela conexão privilegiada; a leitura julgada vai pelo papel sem bypass.
    seeder = new fiscalService.FiscalService(new fiscalPrisma.RlsPrismaFiscalRepository(admin), allowGroup, allowYard, undefined, allowScopes);
    authorizer = new fiscalService.PrismaFiscalYardAuthorizer(runtime, new scopeRepo.RlsUserAccessScopeRepository(runtime), new marksModule.PrismaGroupManagerMarksReader(runtime));
    readService = new fiscalService.FiscalService(new fiscalPrisma.RlsPrismaFiscalRepository(runtime), allowGroup, authorizer, undefined, new scopeRepo.RlsUserAccessScopeRepository(runtime), new branchScope.RlsYardBranchReader(runtime));

    const tag = randomUUID().slice(0, 8);
    seed.group = randomUUID();
    seed.managerTenant = randomUUID();
    seed.tenantA = randomUUID();
    seed.tenantZ = randomUUID();
    await admin.$executeRawUnsafe("INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", seed.group, `Grupo fiscal sintético ${tag}`);
    await admin.$executeRawUnsafe(
      "INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6),($7::uuid,$8,$9)",
      seed.managerTenant, `Gestora ${tag}`, `seg-fiscal-g-${tag}`,
      seed.tenantA, `Fiscal A ${tag}`, `seg-fiscal-a-${tag}`,
      seed.tenantZ, `Fiscal Z ${tag}`, `seg-fiscal-z-${tag}`,
    );
    await admin.$executeRawUnsafe(
      "INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$3::uuid,'2026-01-01'),($2::uuid,$3::uuid,'2026-01-01')",
      seed.managerTenant, seed.tenantA, seed.group,
    );
    const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, seed.tenantA);
    const branchZ = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, seed.tenantZ);
    seed.yardA = (await admin.yard.create({ data: { tenant_id: seed.tenantA, branch_id: branchA, name: "Pátio A", address: "Rua Sintética, 1" } })).id;
    seed.yardB = (await admin.yard.create({ data: { tenant_id: seed.tenantA, branch_id: branchA, name: "Pátio B", address: "Rua Sintética, 2" } })).id;
    await admin.yard.create({ data: { tenant_id: seed.tenantZ, branch_id: branchZ, name: "Pátio Z", address: "Rua Sintética, 3" } });

    const newUser = async (label: string) => {
      const email = `seg-fiscal-${label}-${tag}@example.test`;
      const user = await admin.user.create({ data: { tenant_id: seed.tenantA, name: `Fiscal ${label}`, email } });
      const actor: Actor = { tenantId: seed.tenantA, userId: user.id, email, authType: "jwt", roles: ["manager"], permissions: ["fiscal_documents:read", "fiscal_config:manage"] };
      return actor;
    };
    seed.owner = (await newUser("dono")).userId;
    const scope = (actor: Actor, scopeType: "ORGANIZATION" | "YARD", yardId: string | null) =>
      admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$5::uuid)",
        seed.tenantA, actor.userId, scopeType, yardId, seed.owner,
      );
    seed.soA = await newUser("so-a");
    seed.org = await newUser("org");
    seed.gestor = await newUser("gestor");
    seed.nada = await newUser("nada");
    seed.mgrA = await newUser("mgr-a");
    seed.semChaves = await newUser("sem-chaves");
    await scope(seed.soA, "YARD", seed.yardA);
    await scope(seed.org, "ORGANIZATION", null);
    await scope(seed.mgrA, "YARD", seed.yardA);
    await scope(seed.semChaves, "YARD", seed.yardA);

    // Marca de gestor do grupo: a identidade do usuário `gestor` (sem concessão de escopo) gere o grupo.
    const identity = randomUUID();
    await admin.authIdentity.create({ data: { id: identity } });
    await admin.economicGroupManager.create({ data: { tenant_id: seed.managerTenant, group_id: seed.group, identity_id: identity } });
    await admin.authIdentityLink.create({ data: { identity_id: identity, tenant_id: seed.tenantA, user_id: seed.gestor.userId, attached_via: "backfill" } });

    // Autorização persistida real das rotas: papel da própria organização + concessões individuais.
    const [{ id: roleId }] = (await admin.$queryRawUnsafe(
      "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'manager', 'Gestor', 'tenant') RETURNING id",
      seed.tenantA,
    )) as Array<{ id: string }>;
    const permissionRows = (await admin.$queryRawUnsafe(
      "SELECT id, key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key",
      ["fiscal_config:manage", "fiscal_documents:read"],
    )) as Array<{ id: string; key: string }>;
    assert.deepEqual(permissionRows.map((row) => row.key), ["fiscal_config:manage", "fiscal_documents:read"], "as 2 chaves da rota existem no banco");
    const permissionId = (key: string) => permissionRows.find((row) => row.key === key)!.id;
    const individual = (actor: Actor, key: string, effect: "allow" | "deny") =>
      admin.$executeRawUnsafe(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, now() - interval '1 hour', $5::timestamptz, 'Concessão do teste SEG-ROTAS F2', $6::uuid, $6::uuid)`,
        seed.tenantA, actor.userId, permissionId(key), effect, effect === "allow" ? new Date(Date.now() + 86_400_000) : null, seed.owner,
      );
    for (const actor of [seed.soA, seed.mgrA, seed.semChaves]) {
      await admin.userRoleAssignment.create({ data: { tenant_id: seed.tenantA, user_id: actor.userId, role_id: roleId } });
    }
    await individual(seed.soA, "fiscal_documents:read", "allow");
    await individual(seed.mgrA, "fiscal_config:manage", "allow");
    await individual(seed.mgrA, "fiscal_documents:read", "deny");
    await individual(seed.semChaves, "fiscal_config:manage", "deny");
    await individual(seed.semChaves, "fiscal_documents:read", "deny");
    const token = (actor: Actor) => signAccessToken({ user_id: actor.userId, tenant_id: actor.tenantId, email: actor.email, roles: ["manager"] });
    seed.tokens = { soA: await token(seed.soA), mgrA: await token(seed.mgrA), semChaves: await token(seed.semChaves) };

    // Configuração fiscal da organização A: classificação, emissor próprio, regra de GRUPO e as regras YARD de A e de B.
    seed.classification = (await seeder.createServiceClassification(seed.org, { serviceCode: "REMOCAO", description: "Remoção de veículo", allBranches: true, effectiveFrom: "2026-01-01" })).id;
    seed.issuer = (await seeder.createIssuerSetting(seed.org, {
      scopeType: "TENANT", issuerDocument: "22345678000190", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/seg-rotas-db", effectiveFrom: "2026-01-01",
    })).id;
    seed.ruleGroup = (await seeder.createTaxRule(seed.org, {
      scopeType: "GROUP", economicGroupId: seed.group, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "12", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
    })).id;
    seed.ruleA = (await seeder.createTaxRule(seed.org, yardRule(seed.yardA))).id;
    seed.ruleB = (await seeder.createTaxRule(seed.org, yardRule(seed.yardB))).id;
  });

  test("SEG-ROTAS F01 · configuração fiscal: ator só do pátio A não recebe a regra YARD do pátio B, e a resposta é igual à de quando a regra de B é apagada", async () => {
    const lida = await readService.listConfigurationForActor(seed.soA);
    assert.deepEqual(yardIdsOf(lida), [seed.yardA], "a regra YARD de B não sai para o ator só de A");
    assert.ok(lida.taxRules.some((rule: Json) => rule.id === seed.ruleGroup), "a regra de grupo segue");
    assert.deepEqual(lida.serviceClassifications.map((item: Json) => item.id), [seed.classification]);
    assert.deepEqual(lida.issuerSettings.map((item: Json) => item.id), [seed.issuer]);
    const { com, sem } = await semARegraDeB(() => readService.listConfigurationForActor(seed.soA));
    assert.deepEqual(com, sem, "a leitura com a regra de B gravada é igual à leitura sem ela");
  });

  test("SEG-ROTAS F02 · list() segue inteiro para a emissão e para resolveIssuerSetting", async () => {
    const inteira = await readService.list(seed.nada);
    assert.deepEqual(yardIdsOf(inteira).sort(), [seed.yardA, seed.yardB].sort(), "list() traz a regra YARD de B ao ator sem escopo");
    assert.equal((await readService.resolveIssuerSetting(seed.nada)).id, seed.issuer, "resolveIssuerSetting segue achando o emissor");
  });

  test("SEG-ROTAS F03 · pela rota HTTP: GET /fiscal/configuration do ator só do pátio A traz a regra de A e não a de B", async () => {
    const reply = await call(seed.tokens.soA, "GET", "/fiscal/configuration");
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const ids = (reply.body.data.taxRules as Json[]).map((rule) => rule.id);
    assert.ok(ids.includes(seed.ruleA), "a regra YARD de A está na resposta HTTP");
    assert.equal(ids.includes(seed.ruleB), false, "a regra YARD de B não está na resposta HTTP");
    assert.deepEqual(yardIdsOf(reply.body.data), [seed.yardA]);
    const { com, sem } = await semARegraDeB(async () => (await call(seed.tokens.soA, "GET", "/fiscal/configuration")).body);
    assert.deepEqual(com, sem, "a resposta HTTP com a regra de B gravada é igual à resposta sem ela");
  });

  test("SEG-ROTAS F06 · gestor do grupo por JWT, com marca ativa e sem concessão de escopo, lê as regras YARD de A e de B", async () => {
    const lida = await readService.listConfigurationForActor(seed.gestor);
    assert.deepEqual(yardIdsOf(lida).sort(), [seed.yardA, seed.yardB].sort());
  });

  test("SEG-ROTAS F07 · leitura igual à escrita: para 4 atores × 2 pátios, assertAccess aceita se e só se a regra aparece na leitura", async () => {
    const esperado: Record<string, [boolean, boolean]> = { soA: [true, false], gestor: [true, true], org: [true, true], nada: [false, false] };
    for (const [nome, [veA, veB]] of Object.entries(esperado)) {
      const actor = (seed as unknown as Record<string, Actor>)[nome]!;
      const lidos = yardIdsOf(await readService.listConfigurationForActor(actor));
      for (const [yardId, ve] of [[seed.yardA, veA], [seed.yardB, veB]] as const) {
        const escrita = await tentar(() => authorizer.assertAccess(actor, yardId));
        assert.equal(lidos.includes(yardId), ve, `${nome}: leitura do pátio ${yardId === seed.yardA ? "A" : "B"}`);
        assert.equal(escrita, ve ? "ok" : "yard_scope_forbidden", `${nome}: escrita no pátio ${yardId === seed.yardA ? "A" : "B"}`);
      }
    }
  });

  test("SEG-ROTAS F08 · pela rota HTTP: quem grava a regra YARD (manage, sem fiscal_documents:read) lê só as regras YARD que pode gravar; sem as duas chaves, 403", async () => {
    // (a) grava a regra YARD de A e lê só as regras YARD de A.
    const criada = await call(seed.tokens.mgrA, "POST", "/fiscal/tax-rules", yardRule(seed.yardA));
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    const lida = await call(seed.tokens.mgrA, "GET", "/fiscal/configuration");
    assert.equal(lida.status, 200, `(a) GET de quem só gerencia: ${JSON.stringify(lida.body)}`);
    assert.deepEqual(
      (lida.body.data.taxRules as Json[]).map((rule) => rule.id).sort(),
      [seed.ruleA, criada.body.data.id].sort(),
      "(a) taxRules = só as regras YARD de A (sem a regra de grupo)",
    );
    assert.deepEqual(lida.body.data.serviceClassifications, [], "(a) classificações vazias");
    assert.deepEqual(lida.body.data.issuerSettings, [], "(a) emissores vazios");
    // (b) a regra YARD de B não aparece.
    assert.equal((lida.body.data.taxRules as Json[]).some((rule) => rule.yardId === seed.yardB), false, "(b) sem a regra de B");
    // (c) sem as duas chaves: 403 permission_required nos dois verbos.
    for (const [method, path, body] of [["GET", "/fiscal/configuration", undefined], ["POST", "/fiscal/tax-rules", yardRule(seed.yardA)]] as const) {
      const recusa = await call(seed.tokens.semChaves, method, path, body);
      assert.equal(recusa.status, 403, `(c) ${method} ${path}`);
      assert.match(JSON.stringify(recusa.body), /permission_required/, `(c) ${method} ${path}: permission_required`);
    }
  });
}

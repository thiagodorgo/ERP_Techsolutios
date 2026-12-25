import "dotenv/config";

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import {
  cleanupIdentityFixture,
  createEphemeralRole,
  withRoleCatalogLock,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { grantAuthLoginCandidatesExecuteToRole } from "./helpers/auth-login-candidates-grant.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { createPrismaClient } from "../src/database/pg-connection.js";

// -----------------------------------------------------------------------------------------------
// B-APP-ORG-2S-c (SC, D3-2) — a saída do grupo derruba os acessos na hora, pelo dia de negócio de
// São Paulo. Suíte -db da fatia: role EFÊMERA NOSUPERUSER NOBYPASSRLS (o RLS existe), semeadura
// direta do par `concessao` (a rota do S2a está em paralelo) e os testes X1 a X6.
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
// O modo `prisma` é forçado ANTES de qualquer import de src/ (o portão e a conferência só existem
// no caminho do banco; sem isso, sessionLiveness devolveria "skipped").
process.env.CORE_SAAS_PERSISTENCE = "prisma";

const connectionString = process.env.DATABASE_URL;

const randomHex = (length: number): string => randomBytes(length).toString("hex");

if (!connectionString) {
  test("B-APP-ORG-2S-c (X1 a X6) exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte.",
  });
} else {
  type Harness = {
    readonly admin: PrismaClient;
    readonly role: EphemeralRole;
    readonly tenantIds: string[];
    readonly groupIds: string[];
  };

  let harnessPromise: Promise<Harness> | undefined;

  const harness = (): Promise<Harness> =>
    (harnessPromise ??= (async () => {
      const admin = createPrismaClient(connectionString);
      const role = await createEphemeralRole(admin, connectionString);

      // O portão e os serviços usam o Prisma GLOBAL; ele é o papel efêmero.
      (globalThis as { prisma?: unknown }).prisma = role.client;

      // A função elevada auth_login_candidates nasce sem EXECUTE (runbook humano). O teste X2
      // (Entrar) precisa listar candidatos sob o papel efêmero; a concessão vive SÓ nesta suíte, no
      // lock de catálogo, e morre junto com a role no teardown (DROP OWNED BY).
      await withRoleCatalogLock(admin, async (tx) => {
        await grantAuthLoginCandidatesExecuteToRole(tx, role.roleName);
      });

      return { admin, role, tenantIds: [], groupIds: [] };
    })());

  after(async () => {
    if (!harnessPromise) {
      return;
    }

    const h = await harnessPromise;

    try {
      await h.admin.userCreationLog.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
      // B-USUARIOS-POR-PATIO F2 — o alcance gravado na concessão referencia `users`: sai antes da fixture.
      await h.admin.userAccessScope.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
      await h.admin.economicGroupMember.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
      await h.admin.economicGroup.deleteMany({ where: { id: { in: h.groupIds } } });
      await cleanupIdentityFixture(h.admin, h.tenantIds);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  type ConcessaoScenario = {
    readonly groupId: string;
    readonly originTenantId: string;
    readonly destTenantId: string;
    readonly originUserId: string;
    readonly destUserId: string;
    readonly identityId: string;
    readonly originSessionId: string;
    readonly destSessionId: string;
    readonly email: string;
  };

  async function newTenant(h: Harness, tag: string): Promise<{ readonly id: string }> {
    const suffix = `${tag}-${Date.now()}-${randomHex(4)}`;
    const tenant = await h.admin.tenant.create({
      data: { name: `SC ${suffix}`, slug: `sc-${suffix.toLowerCase()}` },
    });
    h.tenantIds.push(tenant.id);
    return tenant;
  }

  async function newGroup(h: Harness, tag: string): Promise<{ readonly id: string }> {
    const suffix = `${tag}-${Date.now()}-${randomHex(4)}`;
    const group = await h.admin.economicGroup.create({ data: { name: `SC Grupo ${suffix}` } });
    h.groupIds.push(group.id);
    return group;
  }

  async function insertMembership(
    h: Harness,
    tenantId: string,
    groupId: string,
    validFrom: string,
    validTo: string | null,
  ): Promise<void> {
    if (validTo === null) {
      await h.admin.$executeRaw`
        INSERT INTO economic_group_members (tenant_id, group_id, valid_from)
        VALUES (${tenantId}::uuid, ${groupId}::uuid, ${validFrom}::date)
      `;
      return;
    }

    await h.admin.$executeRaw`
      INSERT INTO economic_group_members (tenant_id, group_id, valid_from, valid_to)
      VALUES (${tenantId}::uuid, ${groupId}::uuid, ${validFrom}::date, ${validTo}::date)
    `;
  }

  async function leaveGroup(h: Harness, tenantId: string): Promise<void> {
    await h.admin.economicGroupMember.deleteMany({ where: { tenant_id: tenantId } });
  }

  async function newUser(h: Harness, tenantId: string, email: string): Promise<{ readonly id: string }> {
    return h.admin.user.create({
      data: { tenant_id: tenantId, name: `Usuário ${email}`, email, status: "active" },
      select: { id: true },
    });
  }

  // Administrador DE VERDADE da organização: papel e vínculo no banco, semeados pela própria suíte (banco só
  // migrado) e sem duplicar o papel que já existir. Só administrador e gestor de unidade dão acesso
  // (D-DONO-2212-SO-ADMIN-E-GESTOR-CRIAM-USUARIO).
  async function newTenantAdmin(h: Harness, tenantId: string, email: string): Promise<{ readonly id: string }> {
    const user = await newUser(h, tenantId, email);
    const role =
      (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key: "tenant_admin" }, select: { id: true } })) ??
      (await h.admin.role.create({
        data: { tenant_id: tenantId, key: "tenant_admin", name: "Administrador", scope: "tenant" },
        select: { id: true },
      }));
    await h.admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
    return user;
  }

  async function linkUser(
    h: Harness,
    identityId: string,
    tenantId: string,
    userId: string,
    attachedVia: string,
  ): Promise<void> {
    await h.admin.authIdentityLink.create({
      data: { identity_id: identityId, tenant_id: tenantId, user_id: userId, attached_via: attachedVia },
    });
  }

  async function newCredential(h: Harness, tenantId: string, userId: string, email: string): Promise<void> {
    await h.admin.localAuthCredential.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        email,
        password_hash: randomHex(32),
        password_algorithm: "scrypt",
      },
    });
  }

  async function newCreationLog(
    h: Harness,
    tenantId: string,
    userId: string,
    originTenantId: string,
  ): Promise<void> {
    await h.admin.userCreationLog.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        origin_tenant_id: originTenantId,
        state: "concessao",
        email_key: randomHex(32),
      },
    });
  }

  async function newSession(h: Harness, tenantId: string, userId: string): Promise<{ readonly id: string }> {
    return h.admin.authSession.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        refresh_token_hash: randomHex(32),
        expires_at: new Date(Date.now() + 3_600_000),
      },
      select: { id: true },
    });
  }

  async function seedConcessaoPair(
    h: Harness,
    tag: string,
    options: { readonly originValidTo?: string | null } = {},
  ): Promise<ConcessaoScenario> {
    const group = await newGroup(h, tag);
    const origin = await newTenant(h, `${tag}p`);
    const dest = await newTenant(h, `${tag}y`);
    await insertMembership(h, origin.id, group.id, "2026-11-01", options.originValidTo ?? null);
    await insertMembership(h, dest.id, group.id, "2026-11-01", null);

    const email = `sc-${tag}-${Date.now()}-${randomHex(4)}@example.com`;
    const originUser = await newUser(h, origin.id, email);
    const destUser = await newUser(h, dest.id, email);
    const identity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });

    await linkUser(h, identity.id, origin.id, originUser.id, "backfill");
    await linkUser(h, identity.id, dest.id, destUser.id, "concessao");
    await newCreationLog(h, dest.id, destUser.id, origin.id);
    await newCredential(h, origin.id, originUser.id, email);
    await newCredential(h, dest.id, destUser.id, email);
    const originSession = await newSession(h, origin.id, originUser.id);
    const destSession = await newSession(h, dest.id, destUser.id);

    return {
      groupId: group.id,
      originTenantId: origin.id,
      destTenantId: dest.id,
      originUserId: originUser.id,
      destUserId: destUser.id,
      identityId: identity.id,
      originSessionId: originSession.id,
      destSessionId: destSession.id,
      email,
    };
  }

  async function coreSaasService(h: Harness): Promise<InstanceType<typeof import("../src/modules/core-saas/services/prisma-core-saas.service.js")["PrismaCoreSaasService"]>> {
    const [{ PrismaCoreSaasService }, { PrismaCoreSaasStore }, { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository }] =
      await Promise.all([
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
      ]);
    const client = h.role.client;
    return new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        client,
        new TenantRepository(client),
        new UserRepository(client),
        new RoleRepository(client),
        new UserRoleRepository(client),
        new AuditLogRepository(client),
      ),
    );
  }

  test("SC·0 — o código sob teste roda como papel NOSUPERUSER NOBYPASSRLS", async () => {
    const h = await harness();
    const rows = await h.admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${h.role.roleName}
    `;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.rolsuper, false, "o papel efêmero não pode ser superusuário");
    assert.equal(rows[0]?.rolbypassrls, false, "o papel efêmero não pode contornar o RLS");
  });

  test("X1 — a origem sai do grupo hoje: o token de Y cai na conferência, usuário inativo, sessões revogadas e auditoria em Y; o par de origem segue entrando", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x1");
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");

    await leaveGroup(h, fx.originTenantId);

    const verdict = await sessionLiveness.check({
      userId: fx.destUserId,
      tenantId: fx.destTenantId,
      sessionId: fx.destSessionId,
    });

    assert.equal(verdict, "inactive", "a próxima requisição com o token de Y dá 401 (o portão recebe inactive)");

    const destUser = await h.admin.user.findFirst({
      where: { id: fx.destUserId, tenant_id: fx.destTenantId },
      select: { status: true },
    });
    assert.equal(destUser?.status, "inactive", "o usuário de Y fica inativo");

    const destSession = await h.admin.authSession.findFirst({
      where: { id: fx.destSessionId, tenant_id: fx.destTenantId },
      select: { revoked_at: true },
    });
    assert.notEqual(destSession?.revoked_at, null, "a sessão de Y cai");

    const audit = await h.admin.auditLog.findFirst({
      where: { tenant_id: fx.destTenantId, action: "user.access_ended_group_exit", entity: "user", entity_id: fx.destUserId },
      select: { id: true },
    });
    assert.ok(audit, "auditoria user.access_ended_group_exit em Y");

    const originVerdict = await sessionLiveness.check({
      userId: fx.originUserId,
      tenantId: fx.originTenantId,
      sessionId: fx.originSessionId,
    });
    assert.equal(originVerdict, "alive", "o par de P segue entrando (vínculo de origem não é concessao)");
  });

  test("X2 — active-tenant: a organização pedida devolve null (a rota responde 403)", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x2a");
    const service = await coreSaasService(h);

    const actor = {
      userId: fx.originUserId,
      tenantId: fx.originTenantId,
      email: fx.email,
      roles: [] as string[],
      authType: "jwt" as const,
    };

    await leaveGroup(h, fx.originTenantId);

    const membership = await service.findMembershipForIdentity(actor, fx.destTenantId);
    assert.equal(membership, null, "active-tenant devolve null (a rota responde 403)");
  });

  test("X2 — Entrar: Y não é candidato, o par de origem segue candidato", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x2b");
    const service = await coreSaasService(h);

    await leaveGroup(h, fx.originTenantId);

    const candidates = await service.listLoginCandidates(fx.email);
    assert.deepEqual(
      candidates.map((candidate) => candidate.tenantId),
      [fx.originTenantId],
      "o Entrar exclui Y; o par de origem segue candidato",
    );
  });

  test("X2 — renovação: a sessão de Y responde 401 (revoked)", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x2c");

    const { AuthSessionService } = await import("../src/modules/auth/index.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const sessions = new AuthSessionService((tenantId, work) => withTenantRls(h.role.client, tenantId, work));
    const created = await sessions.createSession({ tenant_id: fx.destTenantId, user_id: fx.destUserId });

    await leaveGroup(h, fx.originTenantId);

    const refresh = await sessions.refreshSession(created.refreshToken);
    assert.deepEqual(refresh, { ok: false, reason: "revoked" }, "a renovação responde 401 (revoked)");
  });

  test("X3 — Y sai do grupo: os acessos que Y deu caem, os que Y recebeu caem e os logins criados em Y seguem", async () => {
    const h = await harness();
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");

    const group = await newGroup(h, "x3");
    const origin = await newTenant(h, "x3p");
    const dest = await newTenant(h, "x3y");
    await insertMembership(h, origin.id, group.id, "2026-11-01", null);
    await insertMembership(h, dest.id, group.id, "2026-11-01", null);

    const emailGiven = `sc-x3-given-${Date.now()}-${randomHex(4)}@example.com`;
    const emailReceived = `sc-x3-received-${Date.now()}-${randomHex(4)}@example.com`;
    const emailHome = `sc-x3-home-${Date.now()}-${randomHex(4)}@example.com`;

    // (a) Y deu acesso a P: par em P, origem Y.
    const givenUserP = await newUser(h, origin.id, emailGiven);
    const givenIdentity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
    await linkUser(h, givenIdentity.id, origin.id, givenUserP.id, "concessao");
    await newCreationLog(h, origin.id, givenUserP.id, dest.id);
    await newCredential(h, origin.id, givenUserP.id, emailGiven);
    const givenSessionP = await newSession(h, origin.id, givenUserP.id);

    // (b) P deu acesso a Y: par em Y, origem P (a direção que a MX5 protege).
    const receivedUserY = await newUser(h, dest.id, emailReceived);
    const receivedIdentity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
    await linkUser(h, receivedIdentity.id, dest.id, receivedUserY.id, "concessao");
    await newCreationLog(h, dest.id, receivedUserY.id, origin.id);
    await newCredential(h, dest.id, receivedUserY.id, emailReceived);
    const receivedSessionY = await newSession(h, dest.id, receivedUserY.id);

    // (c) login criado em Y (vínculo próprio, não concessao).
    const homeUserY = await newUser(h, dest.id, emailHome);
    const homeIdentity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
    await linkUser(h, homeIdentity.id, dest.id, homeUserY.id, "backfill");
    await newCredential(h, dest.id, homeUserY.id, emailHome);
    const homeSessionY = await newSession(h, dest.id, homeUserY.id);

    await leaveGroup(h, dest.id);

    const givenVerdict = await sessionLiveness.check({
      userId: givenUserP.id,
      tenantId: origin.id,
      sessionId: givenSessionP.id,
    });
    assert.equal(givenVerdict, "inactive", "o acesso que Y deu a P cai");

    const receivedVerdict = await sessionLiveness.check({
      userId: receivedUserY.id,
      tenantId: dest.id,
      sessionId: receivedSessionY.id,
    });
    assert.equal(receivedVerdict, "inactive", "o acesso que Y recebeu de P cai (a MX5 morre aqui)");

    const homeVerdict = await sessionLiveness.check({
      userId: homeUserY.id,
      tenantId: dest.id,
      sessionId: homeSessionY.id,
    });
    assert.equal(homeVerdict, "alive", "login criado em Y (não concessao) segue entrando");
  });

  test("X4 — saída agendada: antes do dia funciona; com o relógio no dia de São Paulo, cai", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x4", { originValidTo: "2026-11-21" });
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");
    const { groupProbeClock } = await import("../src/modules/core-saas/services/group-peer-probe.js");

    const realNow = groupProbeClock.now;

    try {
      // 22:30 de São Paulo do dia 20/11: a saída marcada para 21/11 ainda não vale.
      groupProbeClock.now = () => new Date("2026-11-21T01:30:00Z");
      const before = await sessionLiveness.check({
        userId: fx.destUserId,
        tenantId: fx.destTenantId,
        sessionId: fx.destSessionId,
      });
      assert.equal(before, "alive", "antes do dia, o par concessao segue vivo");

      const activeBefore = await h.admin.user.findFirst({
        where: { id: fx.destUserId, tenant_id: fx.destTenantId },
        select: { status: true },
      });
      assert.equal(activeBefore?.status, "active");

      // 00:00 de São Paulo do dia 21/11: a saída passa a valer.
      groupProbeClock.now = () => new Date("2026-11-21T03:00:00Z");
      const after = await sessionLiveness.check({
        userId: fx.destUserId,
        tenantId: fx.destTenantId,
        sessionId: fx.destSessionId,
      });
      assert.equal(after, "inactive", "no dia de São Paulo, o par concessao cai");

      const activeAfter = await h.admin.user.findFirst({
        where: { id: fx.destUserId, tenant_id: fx.destTenantId },
        select: { status: true },
      });
      assert.equal(activeAfter?.status, "inactive");
    } finally {
      groupProbeClock.now = realNow;
    }
  });

  test("X5 — par que não é concessao: exatamente 1 leitura (o modo do vínculo), nenhuma leitura de grupo e nenhuma queda", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x5");

    const { withTenantRls } = await import("../src/database/rls.js");
    const { isGrantOutsideGroup } = await import("../src/modules/core-saas/services/grant-group-guard.js");

    const counts = { link: 0, group: 0, log: 0 };

    const wrap = (tx: Prisma.TransactionClient): Prisma.TransactionClient =>
      new Proxy(tx, {
        get(target, prop) {
          if (prop === "authIdentityLink") {
            return new Proxy(Reflect.get(target, prop), {
              get(target2, prop2) {
                const value = Reflect.get(target2, prop2);
                if (prop2 === "findFirst") {
                  return (...args: unknown[]) => {
                    counts.link += 1;
                    return (value as (...a: unknown[]) => unknown).apply(target2, args);
                  };
                }
                return typeof value === "function" ? value.bind(target2) : value;
              },
            });
          }
          if (prop === "userCreationLog") {
            return new Proxy(Reflect.get(target, prop), {
              get(target2, prop2) {
                const value = Reflect.get(target2, prop2);
                if (prop2 === "findFirst") {
                  return (...args: unknown[]) => {
                    counts.log += 1;
                    return (value as (...a: unknown[]) => unknown).apply(target2, args);
                  };
                }
                return typeof value === "function" ? value.bind(target2) : value;
              },
            });
          }
          if (prop === "$queryRaw") {
            const value = Reflect.get(target, prop);
            return (...args: unknown[]) => {
              counts.group += 1;
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          }
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

    // O par de origem (P, originUserId) tem vínculo próprio (backfill), não concessao.
    const outside = await withTenantRls(h.role.client, fx.originTenantId, (tx) =>
      isGrantOutsideGroup(wrap(tx), fx.originTenantId, fx.originUserId),
    );

    assert.equal(outside, false, "par não concessao nunca cai");
    assert.deepEqual(
      counts,
      { link: 1, group: 0, log: 0 },
      "exatamente 1 leitura: o modo do vínculo; nenhuma leitura de grupo nem do registro de origem",
    );

    const user = await h.admin.user.findFirst({
      where: { id: fx.originUserId, tenant_id: fx.originTenantId },
      select: { status: true },
    });
    assert.equal(user?.status, "active", "nenhuma queda: o usuário segue ativo");
  });

  test("X6 — reativar par concessao fora do grupo responde 409 access_outside_group", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x6");
    const service = await coreSaasService(h);
    const { CoreSaasError } = await import("../src/modules/core-saas/types/core-saas.types.js");

    await leaveGroup(h, fx.originTenantId);

    await h.admin.user.update({ where: { id: fx.destUserId }, data: { status: "inactive" } });

    await assert.rejects(
      service.updateUser(
        { userId: fx.destUserId, tenantId: fx.destTenantId, status: "active" },
        { tenantId: fx.destTenantId, userId: fx.originUserId, roles: [], permissions: [], explicitPermissions: false },
      ),
      (error: unknown) =>
        error instanceof CoreSaasError &&
        error.statusCode === 409 &&
        error.reason === "access_outside_group",
      "reativar par fora do grupo recusa com 409 access_outside_group",
    );
  });

  // B-APP-ORG-2S-c (SC) · X7 (Emenda 1.8.3.13 §5.5) — a origem gravada pela concessão REAL (o
  // `grantUserAccess` do S2a, o mesmo que a rota `POST /api/v1/users/access-grants` chama), com Y de id
  // MENOR que X: Y e depois Z recebem o login de X. Caso 1: X sai do grupo e os acessos de Y e de Z caem.
  // Caso 2: Y sai do grupo, o de Y cai e o de Z continua (a origem de Z é X, nunca Y). Mutação: MO1.
  async function newTenantWithId(h: Harness, id: string, tag: string): Promise<{ readonly id: string }> {
    const suffix = `${tag}-${Date.now()}-${randomHex(4)}`;
    const tenant = await h.admin.tenant.create({
      data: { id, name: `SC ${suffix}`, slug: `sc-${suffix.toLowerCase()}` },
    });
    h.tenantIds.push(tenant.id);
    return tenant;
  }

  type X7Scenario = {
    readonly xTenantId: string;
    readonly yTenantId: string;
    readonly zTenantId: string;
    readonly xUserId: string;
    readonly yUserId: string;
    readonly zUserId: string;
    readonly xSessionId: string;
    readonly ySessionId: string;
    readonly zSessionId: string;
  };

  async function grantByRealConcession(h: Harness, tag: string): Promise<X7Scenario> {
    const service = await coreSaasService(h);
    // O papel fixo que o "dar acesso" atribui; chave provisionada, nunca apagada por teste.
    await ensureSharedGlobalRole(h.admin, { key: "field_technician", name: "Técnico de Campo", scope: "tenant" });
    const group = await newGroup(h, tag);
    const x = await newTenant(h, `${tag}x`);
    const y = await newTenantWithId(h, `00000000-0000-4000-8000-${randomHex(6)}`, `${tag}y`);
    const z = await newTenantWithId(h, `ffffffff-ffff-4fff-8fff-${randomHex(6)}`, `${tag}z`);
    assert.ok(y.id < x.id, "X7 (fixture): o id de Y é menor que o de X");

    for (const tenantId of [x.id, y.id, z.id]) {
      await insertMembership(h, tenantId, group.id, "2026-11-01", null);
    }

    const email = `sc-${tag}-${Date.now()}-${randomHex(4)}@example.com`;
    const xUser = await newUser(h, x.id, email);
    const identity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
    await linkUser(h, identity.id, x.id, xUser.id, "backfill");
    await newCredential(h, x.id, xUser.id, email);

    const grant = async (tenantId: string, label: string) => {
      const actor = await newTenantAdmin(h, tenantId, `sc-${tag}-adm-${randomHex(4)}@example.com`);
      const outcome = await service
        .grantUserAccess(
          { tenantId, name: "Técnico do grupo", email, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] },
          { tenantId, userId: actor.id, roles: ["tenant_admin"], permissions: [], explicitPermissions: false },
        )
        .then(
          (granted) => ({ granted, reason: null as string | null }),
          (error: unknown) => ({ granted: null, reason: (error as { reason?: string }).reason ?? String(error) }),
        );
      assert.equal(outcome.reason, null, `X7: a concessão real a ${label} é aceita (o login nasceu em X; a origem é X)`);
      return outcome.granted!;
    };

    const grantedY = await grant(y.id, "Y");
    const grantedZ = await grant(z.id, "Z");

    const origins = await h.admin.userCreationLog.findMany({
      where: { tenant_id: { in: [y.id, z.id] }, state: "concessao" },
      select: { tenant_id: true, origin_tenant_id: true },
    });
    assert.deepEqual(
      origins.map((row) => [row.tenant_id === y.id ? "Y" : "Z", row.origin_tenant_id === x.id ? "X" : "outro"]).sort(),
      [["Y", "X"], ["Z", "X"]],
      "X7: a concessão real grava X como origem de Y e de Z",
    );

    const xSession = await newSession(h, x.id, xUser.id);
    const ySession = await newSession(h, y.id, grantedY.user.id);
    const zSession = await newSession(h, z.id, grantedZ.user.id);

    return {
      xTenantId: x.id,
      yTenantId: y.id,
      zTenantId: z.id,
      xUserId: xUser.id,
      yUserId: grantedY.user.id,
      zUserId: grantedZ.user.id,
      xSessionId: xSession.id,
      ySessionId: ySession.id,
      zSessionId: zSession.id,
    };
  }

  test("X7 (caso 1) — origem pela concessão real, Y de id menor que X: X sai do grupo e os acessos de Y e de Z caem", async () => {
    const h = await harness();
    const fx = await grantByRealConcession(h, "x7a");
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");

    await leaveGroup(h, fx.xTenantId);

    const yVerdict = await sessionLiveness.check({ userId: fx.yUserId, tenantId: fx.yTenantId, sessionId: fx.ySessionId });
    const zVerdict = await sessionLiveness.check({ userId: fx.zUserId, tenantId: fx.zTenantId, sessionId: fx.zSessionId });
    const xVerdict = await sessionLiveness.check({ userId: fx.xUserId, tenantId: fx.xTenantId, sessionId: fx.xSessionId });

    assert.equal(yVerdict, "inactive", "X7 caso 1: o acesso de Y (origem X) cai");
    assert.equal(zVerdict, "inactive", "X7 caso 1: o acesso de Z (origem X) cai");
    assert.equal(xVerdict, "alive", "X7 caso 1: o login de X, onde ele nasceu, segue entrando");
  });

  test("X7 (caso 2) — origem pela concessão real, Y de id menor que X: Y sai do grupo, o acesso de Y cai e o de Z continua", async () => {
    const h = await harness();
    const fx = await grantByRealConcession(h, "x7b");
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");

    await leaveGroup(h, fx.yTenantId);

    const yVerdict = await sessionLiveness.check({ userId: fx.yUserId, tenantId: fx.yTenantId, sessionId: fx.ySessionId });
    const zVerdict = await sessionLiveness.check({ userId: fx.zUserId, tenantId: fx.zTenantId, sessionId: fx.zSessionId });

    assert.equal(yVerdict, "inactive", "X7 caso 2: o acesso de Y, que saiu do grupo, cai");
    assert.equal(zVerdict, "alive", "X7 caso 2: o acesso de Z continua (a origem de Z é X, não Y)");

    const zUser = await h.admin.user.findFirst({ where: { id: fx.zUserId, tenant_id: fx.zTenantId }, select: { status: true } });
    assert.equal(zUser?.status, "active", "X7 caso 2: o usuário de Z segue ativo");
  });

  // ---------------------------------------------------------------------------------------------
  // Emenda 2Sc-J625 (o conserto único da J-625): X2-dir (C1-01), X8 (C1-03), X9 e X9b (C1-04) e
  // X10 (C2-04). Mesmo padrão do X1: papel efêmero do harness(), seedConcessaoPair, leaveGroup e
  // toda leitura de verificação pelo h.admin.
  // ---------------------------------------------------------------------------------------------

  async function groupExitAudits(h: Harness, tenantId: string, userId: string): Promise<number> {
    return h.admin.auditLog.count({
      where: { tenant_id: tenantId, action: "user.access_ended_group_exit", entity: "user", entity_id: userId },
    });
  }

  async function setKnownPassword(h: Harness, tenantId: string, userId: string, password: string): Promise<void> {
    const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
    const hashed = await hashPassword(password);
    await h.admin.localAuthCredential.updateMany({
      where: { tenant_id: tenantId, user_id: userId },
      data: { password_hash: hashed.password_hash, password_algorithm: hashed.password_algorithm },
    });
  }

  test("X2-dir — login direcionado a Y depois da saída: o token sai (a lei aceita), a 1ª requisição com ele dá 401, o refresh dá 401 e o 2º login dá 403 user_inactive", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x2d");
    const service = await coreSaasService(h);
    const [{ createApp }, { getBaseUrl, closeServer, requestJson }] = await Promise.all([
      import("../src/app.js"),
      import("./helpers/auth-identity-fixture.js"),
    ]);

    const password = `Sc-${randomHex(8)}-senha`;
    await setKnownPassword(h, fx.originTenantId, fx.originUserId, password);
    await setKnownPassword(h, fx.destTenantId, fx.destUserId, password);

    const server = createApp(service).listen(0);

    try {
      const baseUrl = await getBaseUrl(server);

      await leaveGroup(h, fx.originTenantId);

      const login = await requestJson(baseUrl, "/api/v1/auth/login", {
        method: "POST",
        body: { email: fx.email, password, tenantId: fx.destTenantId },
      });
      assert.equal(login.status, 200, "X2-dir: o token do login direcionado sai (1.8.2 §4.2)");

      const tokens = login.body.data as { access_token: string; refresh_token: string };

      const me = await requestJson(baseUrl, "/api/v1/me", {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      });
      assert.equal(me.status, 401, "X2-dir: a 1ª requisição com o token de Y dá 401");

      const refresh = await requestJson(baseUrl, "/api/v1/auth/refresh", {
        method: "POST",
        body: { refreshToken: tokens.refresh_token },
      });
      assert.equal(refresh.status, 401, "X2-dir: a renovação de Y dá 401");

      const secondLogin = await requestJson(baseUrl, "/api/v1/auth/login", {
        method: "POST",
        body: { email: fx.email, password, tenantId: fx.destTenantId },
      });
      // B-LEG-M10-01m, P-01 = A: senha certa distingue o usuário desativado.
      assert.equal(secondLogin.status, 403, "X2-dir: o 2º login direcionado a Y dá 403");
      assert.equal(secondLogin.body.error?.reason, "user_inactive");

      const destUser = await h.admin.user.findFirst({
        where: { id: fx.destUserId, tenant_id: fx.destTenantId },
        select: { status: true },
      });
      assert.equal(destUser?.status, "inactive");

      assert.equal(await groupExitAudits(h, fx.destTenantId, fx.destUserId), 1, "X2-dir: uma queda, uma auditoria");
    } finally {
      await closeServer(server);
    }
  });

  test("X8 — P e Y os dois sem grupo (o grupo se desfaz): o acesso que Y recebeu de P cai", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x8");
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");

    await leaveGroup(h, fx.originTenantId);
    await leaveGroup(h, fx.destTenantId);

    const destVerdict = await sessionLiveness.check({
      userId: fx.destUserId,
      tenantId: fx.destTenantId,
      sessionId: fx.destSessionId,
    });
    assert.equal(destVerdict, "inactive", "X8: sem grupo dos dois lados, o par concessao cai (null nunca é o mesmo grupo)");

    const destUser = await h.admin.user.findFirst({
      where: { id: fx.destUserId, tenant_id: fx.destTenantId },
      select: { status: true },
    });
    assert.equal(destUser?.status, "inactive");

    assert.equal(await groupExitAudits(h, fx.destTenantId, fx.destUserId), 1);

    const originVerdict = await sessionLiveness.check({
      userId: fx.originUserId,
      tenantId: fx.originTenantId,
      sessionId: fx.originSessionId,
    });
    assert.equal(originVerdict, "alive");
  });

  test("X9 — uma queda, uma auditoria: 5 conferências depois da saída gravam 1 linha user.access_ended_group_exit em Y", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x9");
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");

    await leaveGroup(h, fx.originTenantId);

    const verdicts: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      verdicts.push(
        await sessionLiveness.check({ userId: fx.destUserId, tenantId: fx.destTenantId, sessionId: fx.destSessionId }),
      );
    }
    assert.deepEqual(verdicts, ["inactive", "inactive", "inactive", "inactive", "inactive"]);

    const destSession = await h.admin.authSession.findFirst({
      where: { id: fx.destSessionId, tenant_id: fx.destTenantId },
      select: { revoked_at: true },
    });
    assert.notEqual(destSession?.revoked_at, null, "a sessão de Y cai");

    assert.equal(
      await groupExitAudits(h, fx.destTenantId, fx.destUserId),
      1,
      "X9: a queda grava 1 auditoria, não 1 por requisição",
    );
  });

  test("X9b — duas conferências em paralelo depois da saída gravam 1 auditoria", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x9b");
    const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");

    await leaveGroup(h, fx.originTenantId);

    const input = { userId: fx.destUserId, tenantId: fx.destTenantId, sessionId: fx.destSessionId };
    const verdicts = await Promise.all([sessionLiveness.check(input), sessionLiveness.check(input)]);
    assert.deepEqual(verdicts, ["inactive", "inactive"]);

    assert.equal(
      await groupExitAudits(h, fx.destTenantId, fx.destUserId),
      1,
      "X9b: na corrida, só quem tirou o usuário de ativo audita",
    );
  });

  test("X10 — confirmAccessGrant sem a linha em_curso falha fechado (CreationLogNotConfirmedError) e não grava nada", async () => {
    const h = await harness();
    const fx = await seedConcessaoPair(h, "x10");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { confirmAccessGrant } = await import("../src/modules/core-saas/services/user-creation-log.js");

    const rowsOf = () =>
      h.admin.userCreationLog.findMany({
        where: { tenant_id: fx.destTenantId, user_id: fx.destUserId },
        select: { seq: true, state: true },
        orderBy: { seq: "asc" },
      });

    const before = await rowsOf();
    const concessao = await h.admin.userCreationLog.findFirst({
      where: { tenant_id: fx.destTenantId, user_id: fx.destUserId, state: "concessao" },
      select: { seq: true },
    });
    assert.ok(concessao, "X10 (fixture): a linha concessao do seedConcessaoPair existe");

    // (a) um seq que não existe; (b) o seq da linha concessao, que já não está em_curso.
    for (const seq of [-1n, concessao.seq]) {
      await assert.rejects(
        withTenantRls(h.role.client, fx.destTenantId, (tx) =>
          confirmAccessGrant(tx, { tenantId: fx.destTenantId, email: fx.email }, seq, fx.destUserId, fx.originTenantId),
        ),
        { name: "CreationLogNotConfirmedError" },
        "X10: a concessão que não confirma a linha falha fechado",
      );
    }

    const after = await rowsOf();
    assert.deepEqual(
      after.map((row) => [row.seq.toString(), row.state]),
      before.map((row) => [row.seq.toString(), row.state]),
    );
  });

  test("X11 — a queda pela saída de grupo respeita a trava do último administrador da empresa inteira", async (t) => {
    const h = await harness();
    const { grantEndedByGroupExit } = await import("../src/modules/core-saas/services/grant-group-guard.js");
    const { withTenantRls } = await import("../src/database/rls.js");

    const endFor = (tenantId: string, userId: string) =>
      withTenantRls(h.role.client, tenantId, (tx) => grantEndedByGroupExit(tx, { tenantId, userId }));

    const statusDe = async (tenantId: string, userId: string): Promise<string | undefined> =>
      (await h.admin.user.findFirst({ where: { id: userId, tenant_id: tenantId }, select: { status: true } }))?.status;

    // Administrador da empresa inteira com vínculo `concessao`: papel tenant_admin e NENHUM alcance gravado (o fallback
    // vale empresa inteira), origem no pátio que sairá do grupo.
    async function seedDeprivedAdmin(originId: string, destId: string, tag: string): Promise<{ readonly id: string }> {
      const email = `sc-x11-${tag}-${Date.now()}-${randomHex(4)}@example.com`;
      const adminUser = await newTenantAdmin(h, destId, email);
      const identity = await h.admin.authIdentity.create({ data: { id: randomUUID() } });
      await linkUser(h, identity.id, destId, adminUser.id, "concessao");
      await newCreationLog(h, destId, adminUser.id, originId);
      await newCredential(h, destId, adminUser.id, email);
      return { id: adminUser.id };
    }

    async function newConcessaoOrg(prefix: string): Promise<{ readonly origin: string; readonly dest: string }> {
      const group = await newGroup(h, prefix);
      const origin = await newTenant(h, `${prefix}p`);
      const dest = await newTenant(h, `${prefix}y`);
      await insertMembership(h, origin.id, group.id, "2026-11-01", null);
      await insertMembership(h, dest.id, group.id, "2026-11-01", null);
      return { origin: origin.id, dest: dest.id };
    }

    await t.test("o único administrador da empresa inteira não é derrubado pela saída do grupo", async () => {
      const { origin, dest } = await newConcessaoOrg("x11a");
      const admin = await seedDeprivedAdmin(origin, dest, "a");

      await leaveGroup(h, origin);

      assert.equal(await endFor(dest, admin.id), false, "a queda é recusada; a conferência não derruba o par");
      assert.equal(await statusDe(dest, admin.id), "active", "o último administrador da empresa inteira segue ativo");
    });

    await t.test("dois administradores em sequência: o primeiro cai, o segundo (agora o único) não", async () => {
      const { origin, dest } = await newConcessaoOrg("x11b");
      const a = await seedDeprivedAdmin(origin, dest, "b1");
      const b = await seedDeprivedAdmin(origin, dest, "b2");

      await leaveGroup(h, origin);

      assert.equal(await endFor(dest, a.id), true, "o primeiro cai; o outro ainda administra a empresa inteira");
      assert.equal(await statusDe(dest, a.id), "inactive");
      assert.equal(await endFor(dest, b.id), false, "o segundo agora é o único e não cai");
      assert.equal(await statusDe(dest, b.id), "active");
    });

    await t.test("dois pedidos ao mesmo tempo encerrando dois administradores: exatamente um cai", async () => {
      const { origin, dest } = await newConcessaoOrg("x11c");
      const a = await seedDeprivedAdmin(origin, dest, "c1");
      const b = await seedDeprivedAdmin(origin, dest, "c2");

      await leaveGroup(h, origin);

      // A MESMA trava de linha da organização (tenants) entra em fila os dois pedidos: quem chega depois relê o que o
      // primeiro gravou. Aqui a linha fica presa pelo admin para os dois pedidos esperarem juntos na trava.
      const gate = await h.admin.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${dest}::uuid FOR UPDATE`;
          const pa = endFor(dest, a.id);
          const pb = endFor(dest, b.id);
          const ambosEsperam = await Promise.race([
            Promise.all([pa, pb]).then(() => false),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 1_000)),
          ]);
          assert.equal(ambosEsperam, true, "os dois pedidos têm de esperar na trava da organização");
          return [pa, pb] as const;
        },
        { timeout: 180_000 },
      );
      const [ra, rb] = await Promise.all(gate);
      assert.deepEqual([ra, rb].sort(), [false, true], "um cai e o outro é segurado");
      const statuses = [await statusDe(dest, a.id), await statusDe(dest, b.id)].sort();
      assert.deepEqual(statuses, ["active", "inactive"], "a organização fica com exatamente um administrador ativo da empresa inteira");
    });
  });
}

import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { createBsan317AdminClient } from "./helpers/bsan317-db.js";
import { assertApplicationNamePropagated, buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

// -----------------------------------------------------------------------------------------------
// B-SEG-USUARIO-ALVO B1b — T-USR-42 e T-USR-51 no Postgres real, sob papel efêmero NOSUPERUSER sem
// BYPASSRLS (o app fala com o banco como o papel de runtime; o admin só semeia e limpa). O alcance
// (user_access_scopes) é GRAVADO: o portão roda pelo leitor oficial em lote (resolveUsersReach →
// readEffectiveReachForTenantUsers), não por dublê.
//
//   T-USR-42  últimas sem B (pátio Y2); histórico de B = resposta do UUID aleatório, byte a byte;
//             histórico de A (Y1) = 200 com o ponto; a própria pessoa lê a sua; ORGANIZATION lê todos;
//             pessoa de OUTRA organização = UUID aleatório (RLS + portão).
//   T-USR-51  posição ao vivo (latestLiveForOperator sob o papel efêmero) e map-start-points de OS de
//             Y1 atribuída a B devolvem "sem posição", iguais ao controle de quem nunca enviou; para
//             ORGANIZATION, a posição de B aparece (controle positivo).
//
// Sem DATABASE_URL o arquivo DECLARA o pulo. Teardown ESCOPADO por tenant_id (nunca curinga).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const APP = buildApplicationName("alvo-local-db");
const LATEST = "/api/v1/field-locations/latest";
const HISTORY = "/api/v1/field-locations/history";

if (!connectionString) {
  test("B-SEG-USUARIO-ALVO B1b (localização no Postgres) exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const taggedUrl = withApplicationName(connectionString!, APP);
    const admin = await createBsan317AdminClient(taggedUrl);
    const role: EphemeralRole = await createEphemeralRole(admin, taggedUrl);

    // O cliente GLOBAL do app passa a ser o do papel efêmero: a rota real roda sem bypass de RLS
    // (mesma montagem do bsan317-consentimento-localizacao-db).
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o app roda sob papel NOSUPERUSER e sem BYPASSRLS");
    await assertApplicationNamePropagated(role.client, APP);

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const client = role.client;
    const core = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        client,
        new repos.TenantRepository(client),
        new repos.UserRepository(client),
        new repos.RoleRepository(client),
        new repos.UserRoleRepository(client),
        new repos.AuditLogRepository(client),
      ),
    );
    const server: Server = createApp(core).listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);

    return { admin, role, server, baseUrl, signAccessToken, tenants: [] as string[] };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      await closeServer(h.server);
      await teardownTenants(h.admin, h.tenants);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  // ------------------------------------------------------------------ semeadura (admin)

  type Actor = { readonly userId: string; readonly headers: Record<string, string> };

  async function newTenant(h: Harness, tag: string): Promise<string> {
    const slug = `alvo-local-${tag}-${randomUUID().slice(0, 8)}`;
    const moduleLiteral = `ARRAY[${TODOS_OS_MODULOS.map((module) => `'${module}'`).join(", ")}]::text[]`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ${moduleLiteral}) RETURNING id`,
      slug,
    );
    h.tenants.push(rows[0]!.id);
    return rows[0]!.id;
  }

  async function newUser(h: Harness, tenantId: string, tag: string): Promise<string> {
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id`,
      tenantId,
      `Usuário ${tag}`,
      `alvo-local-${tag}-${randomUUID().slice(0, 8)}@example.com`,
    );
    return rows[0]!.id;
  }

  async function grantRole(h: Harness, tenantId: string, userId: string, key: string, permissions: readonly string[]): Promise<void> {
    const roles = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id`,
      tenantId,
      key,
      `Papel ${key} ${randomUUID().slice(0, 6)}`,
    );
    for (const permission of permissions) {
      const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO permissions (key, description) VALUES ($1, $1) ON CONFLICT (key) DO UPDATE SET key = EXCLUDED.key RETURNING id`,
        permission,
      );
      await h.admin.$executeRawUnsafe(
        `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)`,
        roles[0]!.id,
        rows[0]!.id,
      );
    }
    await h.admin.$executeRawUnsafe(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      tenantId,
      userId,
      roles[0]!.id,
    );
  }

  async function actorOf(h: Harness, tenantId: string, userId: string, role: string): Promise<Actor> {
    const token = await h.signAccessToken({ user_id: userId, tenant_id: tenantId, email: `${userId}@example.com`, roles: [role] });
    return { userId, headers: { authorization: `Bearer ${token}` } };
  }

  const novoPatio = async (h: Harness, tenantId: string, nome: string): Promise<string> =>
    (await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: nome, address: "Rua do Teste" } })).id;

  async function gravarEscopo(h: Harness, tenantId: string, userId: string, tipo: "ORGANIZATION" | "YARD", yardId?: string): Promise<void> {
    await h.admin.userAccessScope.create({
      data: {
        tenant_id: tenantId,
        user_id: userId,
        scope_type: tipo,
        created_by: userId,
        updated_by: userId,
        ...(tipo === "YARD" ? { yard_id: yardId } : {}),
      },
    });
  }

  async function novoPerfilConsentido(h: Harness, tenantId: string, userId: string): Promise<void> {
    await h.admin.$executeRawUnsafe(
      `INSERT INTO operator_profiles (tenant_id, user_id, full_name, tracking_consent, tracking_consent_at)
       VALUES ($1::uuid, $2::uuid, 'Técnico B1b', true, now())`,
      tenantId,
      userId,
    );
  }

  // B-J5 (D-DONO-2212-CARRO-NO-MAPA-SO-COM-RASTREAMENTO): o T-USR-42 (e) prova a viatura (traccar) do operador B no
  // `/field-locations/latest` para a ORGANIZATION; a D-DONO-2212 exige Frota + rastreamento contratado. A organização já
  // nasce com os módulos todos (TODOS_OS_MODULOS); falta só o contrato: assinatura + addon `addon_tracking`.
  async function seedTrackingContract(h: Harness, tenantId: string): Promise<void> {
    const suffix = randomUUID().slice(0, 8);
    const [base, addon] = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO subscription_plans (code, kind, name) VALUES
         ($1, 'base', $1), ($2, 'addon_tracking', $2) RETURNING id`,
      `alvo-base-${suffix}`,
      `alvo-track-${suffix}`,
    );
    const [subscription] = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenant_subscriptions (tenant_id, plan_id, valid_from)
       VALUES ($1::uuid, $2::uuid, now() - interval '1 day') RETURNING id`,
      tenantId,
      base!.id,
    );
    await h.admin.$executeRawUnsafe(
      `INSERT INTO tenant_subscription_addons (tenant_id, subscription_id, plan_id, valid_from)
       VALUES ($1::uuid, $2::uuid, $3::uuid, now() - interval '1 day')`,
      tenantId,
      subscription!.id,
      addon!.id,
    );
  }

  async function novoPonto(
    h: Harness,
    tenantId: string,
    operatorUserId: string,
    source: "mobile" | "traccar",
    latitude: number,
    longitude: number,
    recordedAt: string,
  ): Promise<void> {
    await h.admin.$executeRawUnsafe(
      `INSERT INTO field_operator_locations (tenant_id, operator_user_id, source, latitude, longitude, recorded_at, metadata)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::timestamptz, '{}'::jsonb)`,
      tenantId,
      operatorUserId,
      source,
      latitude,
      longitude,
      recordedAt,
    );
  }

  type Mundo = {
    readonly tenantId: string;
    readonly patio1: string;
    readonly patio2: string;
    readonly gestorY1: Actor; // manager restrito ao pátio 1
    readonly gestorOrg: Actor; // manager ORGANIZATION (controle positivo)
    readonly opA: string; // técnico do pátio 1, consentido, ponto mobile
    readonly opB: Actor; // técnico do pátio 2, FORA do alcance do gestorY1, ponto traccar (isento de consentimento)
  };

  async function mundo(h: Harness, tag: string): Promise<Mundo> {
    const tenantId = await newTenant(h, tag);
    const patio1 = await novoPatio(h, tenantId, `Pátio 1 ${tag}`);
    const patio2 = await novoPatio(h, tenantId, `Pátio 2 ${tag}`);

    const gestorId = await newUser(h, tenantId, `${tag}-gestor-y1`);
    await grantRole(h, tenantId, gestorId, "manager", ["field_location:read", "field_location:history", "work_orders:read"]);
    await gravarEscopo(h, tenantId, gestorId, "YARD", patio1);

    const orgId = await newUser(h, tenantId, `${tag}-gestor-org`);
    await grantRole(h, tenantId, orgId, "operator", ["field_location:read", "field_location:history", "work_orders:read"]);
    await gravarEscopo(h, tenantId, orgId, "ORGANIZATION");

    const opA = await newUser(h, tenantId, `${tag}-op-a`);
    await grantRole(h, tenantId, opA, "field_technician", ["field_location:send"]);
    await gravarEscopo(h, tenantId, opA, "YARD", patio1);
    await novoPerfilConsentido(h, tenantId, opA);
    await novoPonto(h, tenantId, opA, "mobile", -23.51, -46.61, "2026-12-01T10:00:00Z");

    const opBId = await newUser(h, tenantId, `${tag}-op-b`);
    await grantRole(h, tenantId, opBId, "finance", ["field_location:send", "field_location:read", "field_location:history"]);
    await gravarEscopo(h, tenantId, opBId, "YARD", patio2);
    await novoPonto(h, tenantId, opBId, "traccar", -22.91, -43.21, "2026-12-01T11:00:00Z");

    return {
      tenantId,
      patio1,
      patio2,
      gestorY1: await actorOf(h, tenantId, gestorId, "manager"),
      gestorOrg: await actorOf(h, tenantId, orgId, "operator"),
      opA,
      opB: await actorOf(h, tenantId, opBId, "finance"),
    };
  }

  type Resposta = { readonly status: number; readonly body: any; readonly text?: string };
  const get = async (h: Harness, quem: Actor, caminho: string): Promise<Resposta> => {
    const response = await requestJson(h.baseUrl, caminho, { headers: quem.headers });
    return response as Resposta;
  };
  const dados = (resposta: Resposta): any[] => resposta.body.data as any[];
  const operadores = (resposta: Resposta): string[] => dados(resposta).map((ponto) => ponto.operatorUserId as string);

  // ------------------------------------------------------------------ T-USR-42

  test("T-USR-42: últimas sem B; histórico de B = UUID aleatório; A visível; própria pessoa; ORGANIZATION vê todos", async () => {
    const h = await harness();
    const m = await mundo(h, "t42");
    await seedTrackingContract(h, m.tenantId);

    // (a) últimas do gestor Y1: só A. O ponto traccar de B (mais recente) não aparece, e o corpo não
    // traz nem o id nem a coordenada de B.
    const ultimas = await get(h, m.gestorY1, LATEST);
    assert.equal(ultimas.status, 200, JSON.stringify(ultimas.body));
    assert.deepEqual(operadores(ultimas), [m.opA]);
    const texto = JSON.stringify(ultimas.body);
    assert.ok(!texto.includes(m.opB.userId), "o id de B não viaja");
    assert.ok(!texto.includes("-22.91"), "a coordenada de B não viaja");

    // (b) histórico de B = resposta do UUID aleatório NA MESMA ROTA, byte a byte.
    const deB = await get(h, m.gestorY1, `${HISTORY}?operatorUserId=${m.opB.userId}`);
    const aleatorio = await get(h, m.gestorY1, `${HISTORY}?operatorUserId=${randomUUID()}`);
    assert.equal(deB.status, 200, JSON.stringify(deB.body));
    assert.deepEqual(deB.body, aleatorio.body, "fora do alcance ≡ UUID aleatório");
    assert.deepEqual(dados(deB), []);

    // (c) controle positivo: histórico de A (mesmo pátio) traz o ponto.
    const deA = await get(h, m.gestorY1, `${HISTORY}?operatorUserId=${m.opA}`);
    assert.equal(deA.status, 200, JSON.stringify(deA.body));
    assert.equal(dados(deA).length, 1);
    assert.equal(dados(deA)[0].latitude, -23.51);

    // (d) a própria pessoa sempre vê a dela: B lê o próprio histórico.
    const proprioB = await get(h, m.opB, `${HISTORY}?operatorUserId=${m.opB.userId}`);
    assert.equal(proprioB.status, 200, JSON.stringify(proprioB.body));
    assert.equal(dados(proprioB).length, 1);
    assert.equal(dados(proprioB)[0].latitude, -22.91);

    // (e) ORGANIZATION vê todos: últimas com A e B; histórico de B com o ponto.
    const todas = await get(h, m.gestorOrg, LATEST);
    assert.equal(todas.status, 200, JSON.stringify(todas.body));
    assert.deepEqual(operadores(todas).sort(), [m.opA, m.opB.userId].sort());
    const deBOrg = await get(h, m.gestorOrg, `${HISTORY}?operatorUserId=${m.opB.userId}`);
    assert.equal(dados(deBOrg).length, 1);
  });

  test("T-USR-42 isolamento: pessoa de OUTRA organização = UUID aleatório (RLS + portão)", async () => {
    const h = await harness();
    const m = await mundo(h, "t42iso");
    const outraOrg = await newTenant(h, "t42outra");
    const opZ = await newUser(h, outraOrg, "t42-op-z");
    await novoPonto(h, outraOrg, opZ, "traccar", -21.11, -44.44, "2026-12-01T12:00:00Z");

    const ultimas = await get(h, m.gestorY1, LATEST);
    assert.equal(ultimas.status, 200, JSON.stringify(ultimas.body));
    assert.ok(!JSON.stringify(ultimas.body).includes(opZ), "a organização de quem está logado prende a consulta");

    const deZ = await get(h, m.gestorY1, `${HISTORY}?operatorUserId=${opZ}`);
    const aleatorio = await get(h, m.gestorY1, `${HISTORY}?operatorUserId=${randomUUID()}`);
    assert.equal(deZ.status, 200, JSON.stringify(deZ.body));
    assert.deepEqual(deZ.body, aleatorio.body);
    assert.deepEqual(dados(deZ), []);
  });

  test("T-USR-42: pontos fora do alcance não ocupam o limite antes do filtro Prisma", async () => {
    const h = await harness();
    const m = await mundo(h, "t42limite");
    // Cinco registros mais recentes de B preenchem o take=5 do Prisma para limit=1.
    for (let i = 0; i < 5; i++) {
      await novoPonto(h, m.tenantId, m.opB.userId, "traccar", -22.91, -43.21,
        `2026-12-02T10:00:0${i}Z`);
    }
    const limitada = await get(h, m.gestorY1, `${LATEST}?limit=1`);
    assert.equal(limitada.status, 200, JSON.stringify(limitada.body));
    assert.deepEqual(operadores(limitada), [m.opA], "o ponto acessível não fica atrás dos pontos fora do alcance");
  });

  // ------------------------------------------------------------------ T-USR-51

  test("T-USR-51: posição ao vivo de B ausente para o gestor Y1 (serviço sob papel efêmero, alcance do banco)", async () => {
    const h = await harness();
    const m = await mundo(h, "t51svc");
    const [{ FieldLocationService }, { RlsPrismaFieldLocationRepository }] = await Promise.all([
      import("../src/modules/field-location/field-location.service.js"),
      import("../src/modules/field-location/field-location-prisma.repository.js"),
    ]);
    const service = new FieldLocationService(new RlsPrismaFieldLocationRepository(h.role.client));
    const contexto = (userId: string) => ({ tenantId: m.tenantId, userId, roles: [], permissions: [] }) as never;

    const deB = await service.latestLiveForOperator(contexto(m.gestorY1.userId), m.opB.userId);
    assert.equal(deB, undefined, "fora do alcance = sem posição, igual a quem nunca enviou");
    const deA = await service.latestLiveForOperator(contexto(m.gestorY1.userId), m.opA);
    assert.equal(deA?.latitude, -23.51, "mesmo pátio continua visível");
    const deBOrg = await service.latestLiveForOperator(contexto(m.gestorOrg.userId), m.opB.userId);
    assert.equal(deBOrg?.latitude, -22.91, "ORGANIZATION vê a posição de B (controle positivo)");
  });

  test("T-USR-51: map-start-points de OS de Y1 atribuída a B devolve sem posição, como o controle de quem nunca enviou", async () => {
    const h = await harness();
    const m = await mundo(h, "t51map");
    // Controle: técnico do pátio 1, consentido, SEM ponto nenhum.
    const opC = await newUser(h, m.tenantId, "t51map-op-c");
    await grantRole(h, m.tenantId, opC, "inventory", ["field_location:send"]);
    await gravarEscopo(h, m.tenantId, opC, "YARD", m.patio1);
    await novoPerfilConsentido(h, m.tenantId, opC);

    const novaOs = async (titulo: string, atribuidaA: string): Promise<string> => {
      const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO work_orders (tenant_id, code, title, status, assigned_user_id, yard_id)
         VALUES ($1::uuid, $2, $3, 'assigned', $4::uuid, $5::uuid) RETURNING id`,
        m.tenantId,
        `B1B-${randomUUID().slice(0, 8)}`,
        titulo,
        atribuidaA,
        m.patio1,
      );
      return rows[0]!.id;
    };
    const osDeB = await novaOs("OS de B (Y2)", m.opB.userId);
    const osControle = await novaOs("OS sem posição", opC);
    const tecnico = async (quem: Actor, workOrderId: string) => {
      const resposta = await get(h, quem, `/api/v1/work-orders/${workOrderId}/map-start-points`);
      assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
      return (resposta.body.data as any)?.technician ?? null;
    };

    // Para o gestor Y1, a OS atribuída a B vem SEM a posição dele — exatamente como a OS de quem nunca
    // enviou posição (a origem segue disponível; o mapa degrada igual).
    const semPosicao = await tecnico(m.gestorY1, osDeB);
    const controle = await tecnico(m.gestorY1, osControle);
    assert.deepEqual(semPosicao, controle, "fora do alcance ≡ nunca enviou");
    assert.equal(semPosicao, null);

    // Controle positivo: ORGANIZATION vê a posição de B na mesma OS.
    const paraOrg = await tecnico(m.gestorOrg, osDeB);
    assert.equal(paraOrg?.latitude, -22.91);
    assert.equal(paraOrg?.longitude, -43.21);
  });

  // ------------------------------------------------------------------ teardown escopado

  async function teardownTenants(admin: Harness["admin"], tenants: readonly string[]): Promise<void> {
    for (const tenantId of tenants) {
      for (const sql of [
        "DELETE FROM field_operator_locations WHERE tenant_id = $1::uuid",
        "DELETE FROM work_orders WHERE tenant_id = $1::uuid",
        "DELETE FROM operator_profiles WHERE tenant_id = $1::uuid",
        "DELETE FROM audit_logs WHERE tenant_id = $1::uuid",
        "DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid",
        "DELETE FROM yards WHERE tenant_id = $1::uuid",
        "DELETE FROM branches WHERE tenant_id = $1::uuid",
        "DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)",
        "DELETE FROM user_role_assignments WHERE tenant_id = $1::uuid",
        "DELETE FROM roles WHERE tenant_id = $1::uuid",
        "DELETE FROM users WHERE tenant_id = $1::uuid",
        "DELETE FROM tenant_subscription_addons WHERE tenant_id = $1::uuid",
        "DELETE FROM tenant_subscriptions WHERE tenant_id = $1::uuid",
        "DELETE FROM tenants WHERE id = $1::uuid",
      ]) {
        await admin.$executeRawUnsafe(sql, tenantId);
      }
    }
  }
}

import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { completarSegundoFator } from "./helpers/users-seg-desativado-sessao.js";

// B-DEPLOY-ACESSOS-INICIAIS · F7 (CA-26, CA-27) — aviso e anexo da Frota só para quem tem a tela da Frota liberada.
//
// Tudo pela rede, com SESSÃO DE VERDADE: pessoa com senha no banco, `POST /auth/login`, token no pedido, o aplicativo de
// produção e um papel de banco NOSUPERUSER NOBYPASSRLS. A fonte gravada lê multa, seguro, dano e manutenção;
// desde D-DONO-0101 o perfil abre telas; este cenário fecha cada tela por negação individual. Nada depende da semente.

const connectionString = process.env.DATABASE_URL;

const TYPES = [
  { entityType: "damage", screen: "screen:fleet.damages" },
  { entityType: "fine", screen: "screen:fleet.fines" },
  { entityType: "insurance_policy", screen: "screen:fleet.insurance" },
  { entityType: "maintenance_order", screen: "screen:fleet.maintenance" },
] as const;
const SCREENS = TYPES.map((item) => item.screen);
const FLEET_SOURCES = ["fine", "insurance_policy", "maintenance_order", "maintenance_item"] as const;

const ROLE_PERMISSIONS = [
  "notifications:read",
  "notifications:update",
  "notifications:create",
  ...["damages", "fines", "insurance_policies", "maintenance_orders"].flatMap((area) => [`${area}:read`, `${area}:create`, `${area}:update`]),
  "impound:read",
  "impound:create",
  "impound:update",
  "impound:notify",
  "legacy_archive:read_people",
];

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "latin1");

type LoginReply = Awaited<ReturnType<typeof requestJson>>;
type Person = { readonly userId: string; readonly token: string };
type Session = Person & { readonly refreshToken: string; readonly sessionId: string };
type Reply = { readonly status: number; readonly body: Record<string, any>; readonly text: string };
type Org = {
  readonly tenantId: string;
  readonly vehicleId: string;
  readonly entities: Readonly<Record<string, string>>;
  readonly person: (name: string, role: "manager" | "tenant_admin", screens?: readonly string[]) => Promise<Session>;
};

if (!connectionString) {
  test("T-26 e T-27 (avisos e anexos da Frota) exigem DATABASE_URL", { skip: "PostgreSQL migrado necessário" });
  test("T-26A serviço recusa o reenvio próprio da Frota após revogação e não insere aviso invisível", async () => {
    const { ScheduledNotificationService } = await import("../src/modules/notifications/scheduled-notification.service.js");
    const { InMemoryScheduledNotificationRepository } = await import("../src/modules/notifications/scheduled-notification.repository.js");
    const { createMemoryNotificationService } = await import("../src/modules/notifications/notification.service.js");
    const repository = new InMemoryScheduledNotificationRepository();
    const service = new ScheduledNotificationService(repository, createMemoryNotificationService(), async () => true);
    const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
    const fleetNotice = {
      title: "Vencimento de seguro",
      message: "Apólice de teste",
      notify_at: new Date(Date.now() + 86_400_000).toISOString(),
      visibility: "private",
      source_type: "insurance_policy",
      source_id: randomUUID(),
      client_action_id: randomUUID(),
    };
    const created = await service.create({ ...actor, permissions: ["screen:fleet.insurance"] }, fleetNotice);
    const conflict = { statusCode: 409, reason: "duplicate_client_action_id" };

    await assert.rejects(service.create(actor, { ...fleetNotice, source_type: "manual" }), conflict);
    await assert.rejects(service.create(actor, { ...fleetNotice, client_action_id: randomUUID() }), conflict);
    assert.deepEqual(await repository.listByCreator(actor.tenantId, actor.userId), [created]);
  });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let startApp: () => Server;
  let storageDir = "";
  let baseUrl = "";
  const tenantIds: string[] = [];
  let on: Org;
  let off: Org;

  const rows = async (sql: string, ...params: unknown[]): Promise<Array<Record<string, any>>> => admin.$queryRawUnsafe(sql, ...params);
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await rows(`${sql} RETURNING id::text`, ...params))[0]!.id;

  async function call(person: Person, method: string, path: string, body?: FormData | Record<string, unknown>): Promise<Reply> {
    const json = body !== undefined && !(body instanceof FormData);
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${person.token}`, ...(json ? { "content-type": "application/json" } : {}) },
      body: json ? JSON.stringify(body) : (body as FormData | undefined),
    });
    const text = await response.text();
    let parsed: Record<string, any> = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      // O download devolve o arquivo, não JSON.
    }
    return { status: response.status, body: parsed, text };
  }

  async function grant(tenantId: string, userId: string, key: string, effect: "allow" | "deny" = "allow", expired = false): Promise<void> {
    const permission = await ensurePermission(admin, key);
    if (!expired) await admin.userPermissionGrant.updateMany({
      where: { tenant_id: tenantId, user_id: userId, permission_id: permission.id, effect: effect === "allow" ? "deny" : "allow", revoked_at: null },
      data: { revoked_at: new Date() },
    });
    await admin.$executeRawUnsafe(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, now() - interval '2 hours', now() + CASE WHEN $5 THEN interval '-1 hour' ELSE interval '1 year' END, 'Arranjo do teste', $2::uuid, $2::uuid)
       ON CONFLICT (tenant_id, user_id, permission_id, effect)
       DO UPDATE SET starts_at = EXCLUDED.starts_at, expires_at = EXCLUDED.expires_at, revoked_at = NULL`,
      tenantId,
      userId,
      permission.id,
      effect,
      expired,
    );
  }

  /**
   * Login de verdade. O freio de tentativas é por endereço e por instância do aplicativo; aqui dezenas de pessoas entram do
   * mesmo endereço, então cada uma entra por uma instância própria do MESMO aplicativo (o freio continua ligado).
   */
  async function signIn(tenantId: string, email: string, password: string): Promise<Omit<Session, "userId">> {
    const door = startApp();
    try {
      const doorUrl = await getBaseUrl(door);
      let login: LoginReply = await requestJson(doorUrl, "/api/v1/auth/login", { method: "POST", body: { tenantId, email, password } });
      // Perfil de gestão é obrigado ao segundo fator: o teste faz o cadastro e o código, como a pessoa faria.
      if (login.status === 401 && login.body.error?.code === "MFA_ENROLLMENT_REQUIRED") {
        login = (await completarSegundoFator(doorUrl, email, login.body.error as { code: string; challenge_token?: string })) as LoginReply;
      }
      assert.equal(login.status, 200, JSON.stringify(login.body));
      const session = login.body.data as { access_token: string; refresh_token: string; session_id: string };
      return { token: session.access_token, refreshToken: session.refresh_token, sessionId: session.session_id };
    } finally {
      door.closeAllConnections();
      await closeServer(door);
    }
  }

  async function seedOrg(label: string, modules: readonly string[]): Promise<Org> {
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../src/modules/auth/index.js");
    const { getRolePermissions } = await import("../src/modules/core-saas/permissions/catalog.js");
    const slug = `frota-frestas-${label}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one("INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, $2::text[])", slug, modules);
    tenantIds.push(tenantId);

    const roleIds: Record<string, string> = {};
    for (const key of ["manager", "tenant_admin"] as const) {
      roleIds[key] = await one("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $2, 'tenant')", tenantId, key);
      const fromCatalog = getRolePermissions(key) as readonly string[];
      const defaults: readonly string[] = key === "tenant_admin" ? SCREENS : ["screen:fleet.damages", "screen:fleet.maintenance"];
      for (const screen of SCREENS) assert.equal(fromCatalog.includes(screen), defaults.includes(screen), `${key}: padrão aprovado de ${screen}`);
      for (const permissionKey of ROLE_PERMISSIONS) {
        const permission = await ensurePermission(admin, permissionKey);
        await admin.$executeRawUnsafe("INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)", roleIds[key], permission.id);
      }
    }

    const vehicleId = await one("INSERT INTO vehicles (tenant_id, plate, model, type, year) VALUES ($1::uuid, $2, 'Guincho', 'PESADO', 2020)", tenantId, `T${slug.slice(-7)}`);
    const entities = {
      damage: await one("INSERT INTO damages (tenant_id, vehicle_id, data, gravidade, descricao, discount_status) VALUES ($1::uuid, $2::uuid, now(), 'leve', 'Risco na porta', 'no_driver')", tenantId, vehicleId),
      fine: await one("INSERT INTO fines (tenant_id, vehicle_id, numero_auto, data_infracao, orgao, valor, prazo_pagamento) VALUES ($1::uuid, $2::uuid, 'AUTO-SIGILO', now() - interval '20 days', 'DER', 100, now() + interval '3 days')", tenantId, vehicleId),
      insurance_policy: await one("INSERT INTO insurance_policies (tenant_id, vehicle_id, seguradora, numero_apolice, vigencia_inicio, vigencia_fim, valor) VALUES ($1::uuid, $2::uuid, 'Seguradora', 'APOLICE-SIGILO', now() - interval '300 days', now() + interval '5 days', 1000)", tenantId, vehicleId),
      maintenance_order: await one("INSERT INTO maintenance_orders (tenant_id, vehicle_id, type, status, scheduled_for, description) VALUES ($1::uuid, $2::uuid, 'preventiva', 'agendada', now() + interval '3 days', 'Revisão')", tenantId, vehicleId),
    };

    const credentials = new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
      findByIdForTenant: (userId: string, tenant: string) =>
        admin.user.findFirst({ where: { id: userId, tenant_id: tenant }, select: { id: true, tenant_id: true, email: true } }),
    });

    const person: Org["person"] = async (name, roleKey, screens = []) => {
      const email = `frota-frestas-${randomUUID()}@example.invalid`;
      const password = `Senha-${randomUUID()}`;
      const userId = await one("INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active')", tenantId, name, email);
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleIds[roleKey] } });
      await one("INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)", tenantId, userId);
      await credentials.createCredentialForUser({ tenant_id: tenantId, user_id: userId, email, password });
      const profile = getRolePermissions(roleKey) as readonly string[];
      for (const screen of SCREENS) {
        if (screens.includes(screen)) await grant(tenantId, userId, screen);
        else if (profile.includes(screen)) await grant(tenantId, userId, screen, "deny");
      }
      return { userId, ...(await signIn(tenantId, email, password)) };
    };

    return { tenantId, vehicleId, entities, person };
  }

  /** Aviso gravado antes desta regra existir: direto na tabela, com a idade pedida em minutos. */
  const oldNotice = (org: Org, person: Person, sourceType: string | null, minutes: number, message = "Aviso comum") =>
    one(
      `INSERT INTO notifications (tenant_id, recipient_user_id, type, title, message, source_type, metadata, created_at)
       VALUES ($1::uuid, $2::uuid, 'antigo', 'Aviso', $3, $4, '{}'::jsonb, now() - ($5 || ' minutes')::interval)`,
      org.tenantId,
      person.userId,
      message,
      sourceType,
      String(minutes),
    );

  const listed = async (person: Person, query = ""): Promise<string[]> => {
    const reply = await call(person, "GET", `/notifications${query}`);
    assert.equal(reply.status, 200, reply.text);
    assert.ok(!reply.text.includes("SIGILO"), `a resposta traz dado da Frota: ${reply.text.slice(0, 300)}`);
    return (reply.body.data as Array<{ id: string }>).map((item) => item.id);
  };
  const unread = async (person: Person): Promise<number> => (await call(person, "GET", "/notifications/unread-count")).body.data.count;
  const storedSources = async (person: Person): Promise<string[]> =>
    (await rows("SELECT DISTINCT source_type AS s FROM notifications WHERE recipient_user_id = $1::uuid ORDER BY 1", person.userId)).map((row) => row.s);

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await rows("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    storageDir = await mkdtemp(join(tmpdir(), "frota-frestas-"));
    process.env.CHECKLIST_STORAGE_PROVIDER = "local";
    process.env.CHECKLIST_STORAGE_LOCAL_DIR = storageDir;
    process.env.EVIDENCE_SCANNER = "noop";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ||= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    ]);
    const client = role.client;
    startApp = () => createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(client), client)).listen(0, "127.0.0.1");
    server = startApp();
    baseUrl = await getBaseUrl(server);
    on = await seedOrg("ligada", ["vehicles", "notifications", "patios"]);
    off = await seedOrg("desligada", ["notifications", "patios"]);
  });

  after(async () => {
    if (server) await closeServer(server);
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    for (const tenantId of tenantIds) {
      const roleIds = (await rows("SELECT id::text FROM roles WHERE tenant_id = $1::uuid", tenantId)).map((row) => row.id as string);
      const identities = (await rows("SELECT DISTINCT identity_id::text AS id FROM auth_identity_links WHERE tenant_id = $1::uuid", tenantId)).map((row) => row.id as string);
      await admin.$transaction(
        async (tx: any) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx, tenantId, roleIds);
          await tx.$executeRawUnsafe("DELETE FROM auth_identities WHERE id = ANY($1::uuid[])", identities);
        },
        { timeout: 60_000 },
      );
    }
    delete (globalThis as { prisma?: unknown }).prisma;
    await role?.drop();
    await admin?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  test("T-26 aviso da Frota só aparece com a tela liberada", async (t) => {
    const manager = await on.person("Gestor sem liberação", "manager");
    const visible = [await oldNotice(on, manager, null, 60), await oldNotice(on, manager, "checklist_run", 50)];
    const hidden: string[] = [];
    // Mais novos que os visíveis: com limite pequeno, ocupariam a página inteira se o recorte viesse depois da consulta.
    for (const [index, source] of FLEET_SOURCES.entries()) hidden.push(await oldNotice(on, manager, source, 10 + index, `Dado SIGILO ${source}`));

    await t.test("lista, filtro por origem, limite e contagem", async () => {
      assert.deepEqual((await listed(manager)).sort(), [...visible].sort());
      for (const source of FLEET_SOURCES) assert.deepEqual(await listed(manager, `?sourceType=${source}`), [], source);
      assert.deepEqual((await listed(manager, "?limit=2")).sort(), [...visible].sort());
      assert.equal(await unread(manager), 2);
    });

    await t.test("ler e arquivar pelo código respondem como aviso que não existe", async () => {
      for (const action of ["read", "archive"]) {
        const missing = await call(manager, "POST", `/notifications/${randomUUID()}/${action}`);
        assert.equal(missing.status, 404);
        for (const id of hidden) {
          const reply = await call(manager, "POST", `/notifications/${id}/${action}`);
          assert.equal(reply.status, 404, `${action} ${reply.text}`);
          assert.deepEqual(reply.body, missing.body);
        }
      }
    });

    await t.test("ler todos não alcança o aviso escondido", async () => {
      assert.equal((await call(manager, "POST", "/notifications/read-all")).body.data.updated, 2);
      const stored = await rows("SELECT status FROM notifications WHERE id = ANY($1::uuid[])", hidden);
      assert.deepEqual(stored.map((row) => row.status), ["unread", "unread", "unread", "unread"]);
    });

    await t.test("o disparo só grava para quem tem a tela, e o total não conta o que a pessoa não vê", async () => {
      const fresh = await on.person("Gestor novo", "manager");
      const orgAdmin = await on.person("Administrador", "tenant_admin");
      const onlyFines = await on.person("Gestor com Multas", "manager", ["screen:fleet.fines"]);
      const everything = await on.person("Gestor com tudo", "manager", SCREENS);
      const denied = await on.person("Gestor com negação", "manager", SCREENS);
      for (const screen of SCREENS) await grant(on.tenantId, denied.userId, screen, "deny");
      const expired = await on.person("Gestor com liberação vencida", "manager");
      for (const screen of SCREENS) await grant(on.tenantId, expired.userId, screen, "allow", true);

      const run = await call(fresh, "POST", "/notifications/fleet-alerts/run");
      assert.equal(run.status, 200, run.text);
      const { maintenance, fines, insurance } = run.body.data;
      assert.deepEqual({ maintenance, fines, insurance }, { maintenance: 0, fines: 0, insurance: 0 });
      for (const person of [fresh, orgAdmin, denied, expired]) assert.deepEqual(await storedSources(person), []);
      assert.deepEqual(await storedSources(onlyFines), ["fine"]);
      assert.deepEqual(await storedSources(everything), ["fine", "insurance_policy", "maintenance_order"]);
      assert.equal(await unread(orgAdmin), 0);

      const seen = (await call(everything, "GET", "/notifications")).text;
      assert.ok(seen.includes("APOLICE-SIGILO") && seen.includes("AUTO-SIGILO"), "com a tela liberada, o aviso continua completo");
      const total = (await call(everything, "POST", "/notifications/fleet-alerts/run")).body.data;
      assert.ok(total.fines > 0 && total.insurance > 0 && total.maintenance > 0, JSON.stringify(total));
    });

    await t.test("liberar Multas mostra só multas; revogar esconde de novo", async () => {
      await grant(on.tenantId, manager.userId, "screen:fleet.fines");
      const withFines = (await call(manager, "GET", "/notifications")).body.data as Array<{ id: string }>;
      assert.deepEqual(withFines.map((item) => item.id).sort(), [...visible, hidden[0]!].sort());
      assert.equal(await unread(manager), 1);
      assert.equal((await call(manager, "POST", `/notifications/${hidden[0]}/read`)).status, 200);

      await admin.$executeRawUnsafe("UPDATE user_permission_grants SET revoked_at = now() WHERE user_id = $1::uuid", manager.userId);
      for (const screen of SCREENS) await grant(on.tenantId, manager.userId, screen, "deny");
      assert.deepEqual((await listed(manager)).sort(), [...visible].sort());
      assert.equal((await call(manager, "POST", `/notifications/${hidden[0]}/archive`)).status, 404);
      const before = await rows("SELECT count(*)::int AS n FROM notifications WHERE recipient_user_id = $1::uuid", manager.userId);
      assert.equal((await call(manager, "POST", "/notifications/fleet-alerts/run")).status, 200);
      assert.deepEqual(await rows("SELECT count(*)::int AS n FROM notifications WHERE recipient_user_id = $1::uuid", manager.userId), before);
    });

    await t.test("com a Frota desligada na organização, o aviso antigo também fica escondido", async () => {
      const person = await off.person("Gestor", "manager");
      const plain = await oldNotice(off, person, null, 5);
      await oldNotice(off, person, "insurance_policy", 1, "Dado SIGILO");
      assert.deepEqual(await listed(person), [plain]);
      assert.equal(await unread(person), 1);
    });
  });

  test("T-26A aviso agendado que nasce da Frota só aparece com a tela liberada", async (t) => {
    const manager = await on.person("Gestor sem liberação", "manager");
    const author = await on.person("Gestor com tudo", "manager", SCREENS);
    const manual = (person: Person, title: string, extra: Record<string, unknown> = {}) =>
      call(person, "POST", "/notifications/scheduled", { title, message: "Reunião", notify_at: "2027-03-01T12:00:00Z", visibility: "private", ...extra });
    const central = async (person: Person, query = "") => {
      const reply = await call(person, "GET", `/notifications/scheduled/central${query}`);
      assert.equal(reply.status, 200, reply.text);
      return { ids: (reply.body.data as Array<{ id: string }>).map((item) => item.id).sort(), total: reply.body.pagination.total as number, text: reply.text };
    };
    const scheduled = (person: Person, source: string | null, minutes = 1) =>
      one(
        `INSERT INTO scheduled_notifications (tenant_id, title, message, notify_at, visibility, custom_recipient_ids, source_type, status, created_by, created_at)
         VALUES ($1::uuid, 'Aviso', $2, '2027-03-01T12:00:00Z', 'private', '[]'::jsonb, $3, 'pending', $4::uuid, now() + ($5 || ' minutes')::interval)`,
        on.tenantId,
        source ? `Dado SIGILO ${source}` : "Aviso comum",
        source,
        person.userId,
        String(minutes),
      );
    const statusOf = async (ids: readonly string[]) =>
      (await rows("SELECT DISTINCT status AS s FROM scheduled_notifications WHERE id = ANY($1::uuid[])", ids)).map((row) => row.s);

    // O caminho do produto: cadastrar a apólice cria sozinho o aviso agendado com o número dela.
    const policy = await call(author, "POST", "/insurance-policies", {
      vehicle_id: on.vehicleId,
      seguradora: "Seguradora",
      numero_apolice: "SIGILO-AGENDADA",
      cobertura: "Colisão",
      vigencia_inicio: "2026-12-01T00:00:00Z",
      vigencia_fim: "2027-12-01T00:00:00Z",
      valor: 10,
    });
    assert.equal(policy.status, 201, policy.text);
    const policyId = policy.body.data.id as string;
    const [created] = await rows(
      "SELECT id::text, title, message, created_by::text FROM scheduled_notifications WHERE tenant_id = $1::uuid AND source_type = 'insurance_policy' AND source_id = $2::uuid",
      on.tenantId, policyId,
    );
    assert.ok(created?.message.includes("SIGILO-AGENDADA"), "a apólice cadastrada cria o aviso agendado");
    assert.equal(created!.created_by, author.userId);
    const fleet = [created!.id as string, await scheduled(author, "fine"), await scheduled(author, "maintenance_item")];
    const mine = await manual(manager, "Meu aviso");
    assert.equal(mine.status, 201, mine.text);
    const common = [mine.body.data.id as string, await scheduled(author, null, -5)].sort();

    await t.test("central: lista, total, filtro e limite ignoram o aviso da Frota", async () => {
      for (const query of ["", "?status=pending", "?limit=2"]) {
        const seen = await central(manager, query);
        assert.deepEqual({ ids: seen.ids, total: seen.total, leak: seen.text.includes("SIGILO") }, { ids: common, total: 2, leak: false }, query);
      }
      const full = await central(author);
      assert.deepEqual(full.ids, [...common, ...fleet].sort());
      assert.ok(full.text.includes("SIGILO-AGENDADA"), "com a tela liberada, a central continua completa");
    });

    await t.test("detalhe e cancelamento respondem como aviso que não existe", async () => {
      const missing = await call(manager, "DELETE", `/notifications/scheduled/central/${randomUUID()}`);
      assert.equal(missing.status, 404);
      for (const id of fleet) {
        for (const [method, path] of [["GET", `/${id}`], ["DELETE", `/${id}`], ["DELETE", `/central/${id}`]] as const) {
          const reply = await call(manager, method, `/notifications/scheduled${path}`);
          assert.equal(reply.status, 404, `${method} ${path}: ${reply.text}`);
          assert.deepEqual(reply.body, missing.body);
        }
      }
      assert.deepEqual(await statusOf(fleet), ["pending"]);
    });

    await t.test("repetir a chave de reenvio de outra pessoa não devolve o aviso da Frota", async () => {
      const replay = await manual(manager, "Reenvio", { client_action_id: `insurance-expiry:${policyId}` });
      assert.equal(replay.status, 409, replay.text);
      assert.ok(!replay.text.includes("SIGILO"));
    });

    await t.test("quem cadastrou e perdeu a liberação deixa de ver o seu, e o envio no dia não aparece", async () => {
      const former = await on.person("Gestor que perdeu a liberação", "manager", SCREENS);
      const own = await scheduled(former, "insurance_policy");
      const list = async () => (await call(former, "GET", "/notifications/scheduled")).body;
      assert.deepEqual((await list()).data.map((item: { id: string }) => item.id), [own]);
      await admin.$executeRawUnsafe("UPDATE user_permission_grants SET revoked_at = now() WHERE user_id = $1::uuid", former.userId);
      for (const screen of SCREENS) await grant(on.tenantId, former.userId, screen, "deny");
      const after = await list();
      assert.deepEqual({ data: after.data, total: after.pagination.total }, { data: [], total: 0 });
      assert.equal((await call(former, "GET", `/notifications/scheduled/${own}`)).status, 404);
      assert.equal((await call(former, "DELETE", `/notifications/scheduled/${own}`)).status, 404);
      assert.deepEqual(await statusOf([own]), ["pending"]);

      await admin.$executeRawUnsafe("UPDATE scheduled_notifications SET notify_at = now() - interval '1 minute' WHERE id = $1::uuid", own);
      assert.equal((await manual(former, "Dispara a fila", { notify_at: new Date(Date.now() - 1000).toISOString() })).status, 201);
      assert.deepEqual(await statusOf([own]), ["fired"]);
      const inbox = await call(former, "GET", "/notifications");
      assert.ok(!inbox.text.includes("SIGILO"), inbox.text);
      assert.equal(await unread(former), 1, "só o aviso manual");
    });

    await t.test("com a tela liberada, o cancelamento pela central continua valendo", async () => {
      assert.equal((await call(author, "DELETE", `/notifications/scheduled/central/${fleet[1]}`)).status, 200);
    });

    await t.test("reenvio próprio respeita a revogação da Frota na mesma sessão renovada", async () => {
      const fleetAction = { client_action_id: `insurance-expiry:${policyId}` };
      const fleetSource = { source_type: "insurance_policy", source_id: policyId };
      const manualAction = { client_action_id: randomUUID() };
      const visible = await manual(author, "Reenvio com a tela liberada", { ...fleetAction, ...fleetSource });
      assert.equal(visible.status, 201, visible.text);
      assert.equal(visible.body.data.id, created!.id);
      assert.equal(visible.body.data.title, created!.title);
      assert.ok(visible.body.data.message.includes("SIGILO-AGENDADA"));
      const originalManual = await manual(author, "Aviso manual", manualAction);
      assert.equal(originalManual.status, 201, originalManual.text);

      assert.equal(await admin.$executeRawUnsafe(
        `UPDATE user_permission_grants SET revoked_at = now()
         WHERE tenant_id = $1::uuid AND user_id = $2::uuid
           AND permission_id = (SELECT id FROM permissions WHERE key = 'screen:fleet.insurance')`,
        on.tenantId, author.userId,
      ), 1);
      assert.ok(author.refreshToken && author.sessionId, "o login deve emitir uma sessão renovável");
      const refresh = await requestJson(baseUrl, "/api/v1/auth/refresh", {
        method: "POST",
        body: { refreshToken: author.refreshToken },
      });
      assert.equal(refresh.status, 200);
      const session = refresh.body.data as { access_token: string; session_id: string };
      assert.equal(session.session_id, author.sessionId);
      const renewed = { userId: author.userId, token: session.access_token };
      const replayManual = await manual(renewed, "Outro título", manualAction);
      assert.equal(replayManual.status, 201, replayManual.text);
      assert.deepEqual(replayManual.body.data, originalManual.body.data);

      // Se algum pedido recusado entrar no disparo inline, o aviso vencido deixa de estar pendente.
      assert.equal(await admin.$executeRawUnsafe(
        "UPDATE scheduled_notifications SET notify_at = now() - interval '1 minute' WHERE tenant_id = $1::uuid AND id = $2::uuid",
        on.tenantId, created!.id,
      ), 1);
      const state = async () => (await rows(
        `SELECT (SELECT count(*)::int FROM scheduled_notifications WHERE tenant_id = $1::uuid) AS scheduled_count,
                (SELECT to_jsonb(s) FROM scheduled_notifications s WHERE tenant_id = $1::uuid AND id = $2::uuid) AS original,
                (SELECT count(*)::int FROM notifications WHERE tenant_id = $1::uuid) AS emitted_count`,
        on.tenantId, created!.id,
      ))[0]!;
      const before = await state();
      assert.equal(before.original.status, "pending");

      for (const [label, extra] of [
        ["reenvio com corpo manual", fleetAction],
        ["reenvio com a fonte original", { ...fleetAction, ...fleetSource }],
        ["pedido novo com fonte invisível", { ...fleetSource, client_action_id: randomUUID(), notify_at: new Date(Date.now() - 60_000).toISOString() }],
      ] as const) {
        const reply = await manual(renewed, "Reenvio", extra);
        assert.equal(reply.status, 409, `${label}: ${reply.text}`);
        assert.equal(reply.body.error?.reason, "duplicate_client_action_id", label);
        assert.ok(!reply.text.includes(created!.title), label);
        assert.ok(!reply.text.includes("SIGILO-AGENDADA"), label);
        assert.deepEqual(await state(), before, label);
      }
    });
  });

  const upload = (person: Person, entityType: string, entityId: string) => {
    const form = new FormData();
    form.set("entityType", entityType);
    form.set("entityId", entityId);
    form.set("file", new Blob([PDF], { type: "application/pdf" }), "documento.pdf");
    return call(person, "POST", "/attachments", form);
  };
  const listFiles = (person: Person, entityType: string, entityId: string) =>
    call(person, "GET", `/attachments?entityType=${entityType}&entityId=${entityId}`);
  const activeFiles = async (entityId: string): Promise<number> =>
    (await rows("SELECT count(*)::int AS n FROM attachments WHERE entity_id = $1::uuid AND deleted_at IS NULL", entityId))[0]!.n;

  test("T-27 anexo da Frota só abre com a tela liberada", async (t) => {
    for (const [label, org] of [["ligado", () => on], ["desligado", () => off]] as const) {
      await t.test(`módulo ${label}: 4 tipos × listar, baixar, enviar e apagar`, async () => {
        const { entities, person } = org();
        const manager = await person("Gestor sem liberação", "manager");
        const orgAdmin = await person("Administrador", "tenant_admin");
        const released = await person("Gestor com tudo", "manager", SCREENS);

        for (const { entityType, screen } of TYPES) {
          const entityId = entities[entityType]!;
          const others = await person(`Gestor sem ${entityType}`, "manager", SCREENS.filter((key) => key !== screen));
          const created = await upload(released, entityType, entityId);
          assert.equal(created.status, 201, `${entityType}: ${created.text}`);
          const attachmentId = created.body.data.id as string;

          for (const closed of [manager, orgAdmin, others]) {
            const replies = {
              list: (await listFiles(closed, entityType, entityId)).status,
              download: (await call(closed, "GET", `/attachments/${attachmentId}/download`)).status,
              upload: (await upload(closed, entityType, entityId)).status,
              remove: (await call(closed, "DELETE", `/attachments/${attachmentId}`)).status,
            };
            assert.deepEqual(replies, { list: 403, download: 403, upload: 403, remove: 403 }, entityType);
            assert.equal(await activeFiles(entityId), 1, `${entityType}: nada foi enviado nem apagado`);
          }

          assert.equal((await listFiles(released, entityType, entityId)).body.items.length, 1);
          const file = await call(released, "GET", `/attachments/${attachmentId}/download`);
          assert.equal(file.status, 200);
          assert.ok(file.text.startsWith("%PDF-1.4"));
          assert.equal((await call(released, "DELETE", `/attachments/${attachmentId}`)).status, 204);
        }
      });
    }

    await t.test("ofício recebido e documento de custódia seguem abertos sem a tela da Frota", async () => {
      const manager = await on.person("Gestor do pátio", "manager");
      const branch = await one("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F7')", on.tenantId);
      const yard = await one("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio', 'Rua 1')", on.tenantId, branch);
      const profile = await one("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Convênio', 'PUBLIC_AGREEMENT')", on.tenantId);
      const process_ = await one(
        `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FRE0F07', 'Autoridade', true, 'Teste', 'IN_CUSTODY', now())`,
        on.tenantId,
        profile,
        yard,
      );
      const received = await one("INSERT INTO impound_received_documents (tenant_id, process_id, received_on, description) VALUES ($1::uuid, $2::uuid, '2026-12-01', 'Ofício')", on.tenantId, process_);

      for (const [entityType, entityId] of [["impound_received_document", received], ["custody_document", process_]] as const) {
        const created = await upload(manager, entityType, entityId);
        assert.equal(created.status, 201, `${entityType}: ${created.text}`);
        const attachmentId = created.body.data.id as string;
        assert.equal((await listFiles(manager, entityType, entityId)).status, 200, entityType);
        assert.equal((await call(manager, "GET", `/attachments/${attachmentId}/download`)).status, 200, entityType);
        assert.equal((await call(manager, "DELETE", `/attachments/${attachmentId}`)).status, 204, entityType);
      }
    });
  });
}

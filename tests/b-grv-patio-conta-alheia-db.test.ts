import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-GRV-PATIO-CONTA-ALHEIA (-db, job `backend-postgres`) — o dinheiro do balcão cai na conta cadastrada no pátio; quem
// edita o pátio só liga conta que pode ligar. Rota real no PostgreSQL, sob papel efêmero NOSUPERUSER NOBYPASSRLS.
//
// Mundo (novo por teste). Organização A, filial F1: pátios P1 (conta C1), P2 (conta C2), P3 (sem conta), P4 (sem conta,
// alheio aos restritos). Filial F2: pátio P5 (conta C5). Contas LIVRE (sem pátio) e INATIVA. Pessoas: r1 = pátio P1;
// r13 = pátios P1 e P3; rf2 = filial F2; org = organização inteira. Organização B: conta CB no pátio PB.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { createEphemeralRole, jwtFixtureActor, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const PERMISSIONS = [
  "yard:create",
  "yard:read",
  "yard:update",
  "charging:create",
  "charging:read",
  "charging:project",
  "charging:settle",
  "impound:read",
  "screen:impound_charges",
  "screen:impound_settlement",
].join(",");
const AGENCY = "7391";
const ACCOUNT_NUMBER = "55012-8";
const ACTION = "yard.financial_account_changed";
const INVALID_ACCOUNT = {
  error: {
    code: "YARD_INVALID",
    reason: "invalid_financial_account_reference",
    message: "The referenced financial account does not exist for this tenant.",
  },
};

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; body: Json };

if (!connectionString) {
  test("B-GRV-PATIO-CONTA-ALHEIA · suíte -db exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const tenants: string[] = [];

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } catch {
      // o módulo de uso de nuvem é opcional para esta suíte
    }
    await role?.drop();
    if (admin && tenants.length > 0) await purgeTenants(admin, tenants);
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  async function call(actor: Actor, method: string, route: string, body?: unknown): Promise<Reply> {
    const response = await fetch(baseUrl + route, {
      method,
      headers: {
        "content-type": "application/json",
        "x-tenant-id": actor.tenantId,
        "x-user-id": actor.userId,
        "x-role": "tenant_admin",
        "x-permissions": PERMISSIONS,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  async function newTenant(slug: string): Promise<string> {
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    return tenantId;
  }

  async function newAccount(tenantId: string, name: string, active = true): Promise<string> {
    return one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, bank_name, agency, account_number, status, is_active)
       VALUES ($1::uuid, $2, 'cash', 'BRL', 0, 'Banco de teste', '${AGENCY}', '${ACCOUNT_NUMBER}', '${active ? "active" : "inactive"}', ${active}) RETURNING id`,
      tenantId,
      name,
    );
  }

  async function newProfile(tenantId: string): Promise<string> {
    return one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
  }

  async function newProcess(tenantId: string, profileId: string, yardId: string): Promise<string> {
    return one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
      tenantId,
      profileId,
      yardId,
    );
  }

  async function newUser(tenantId: string, slug: string, name: string): Promise<string> {
    const userId = await one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
      tenantId,
      name,
      `${slug}-${name}@example.invalid`,
    );
    return userId;
  }

  type Grant = { readonly yard?: string; readonly branch?: string };
  async function grant(tenantId: string, userId: string, grants: readonly Grant[]): Promise<void> {
    for (const { yard, branch } of grants) {
      await admin.$executeRawUnsafe(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, branch_id, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        yard ? "YARD" : branch ? "BRANCH" : "ORGANIZATION",
        yard ?? null,
        branch ?? null,
      );
    }
  }

  async function seedWorld(tag: string) {
    const slug = `grvpc-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await newTenant(slug);
    const branchOf = (tenant: string, code: string) =>
      one(`INSERT INTO branches (tenant_id, name, code, kind, status) VALUES ($1::uuid, $2, $2, 'FILIAL', 'active') RETURNING id`, tenant, code);
    const yardOf = (tenant: string, branch: string, name: string, accountId: string | null) =>
      one(
        `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
        tenant,
        branch,
        name,
        accountId,
      );
    const f1 = await branchOf(tenantId, "F1");
    const f2 = await branchOf(tenantId, "F2");
    const c1 = await newAccount(tenantId, "Caixa um");
    const c2 = await newAccount(tenantId, "Caixa dois");
    const c5 = await newAccount(tenantId, "Caixa cinco");
    const livre = await newAccount(tenantId, "Caixa livre");
    const inativa = await newAccount(tenantId, "Caixa inativa", false);
    const p1 = await yardOf(tenantId, f1, "Pátio Um", c1);
    const p2 = await yardOf(tenantId, f1, "Pátio Dois", c2);
    const p3 = await yardOf(tenantId, f1, "Pátio Três", null);
    const p4 = await yardOf(tenantId, f1, "Pátio Quatro", null);
    const p5 = await yardOf(tenantId, f2, "Pátio Cinco", c5);
    const person = async (name: string, grants: readonly Grant[]): Promise<Actor> => {
      const userId = await newUser(tenantId, slug, name);
      await grant(tenantId, userId, grants);
      return { tenantId, userId };
    };

    const tenantB = await newTenant(`${slug}-b`);
    const cb = await newAccount(tenantB, "Caixa B");
    const pb = await yardOf(tenantB, await branchOf(tenantB, "FB"), "Pátio B", cb);

    return {
      tenantId, tenantB, f1, f2, c1, c2, c5, livre, inativa, cb, p1, p2, p3, p4, p5, pb,
      r1: await person("r1", [{ yard: p1 }]),
      r13: await person("r13", [{ yard: p1 }, { yard: p3 }]),
      rf2: await person("rf2", [{ branch: f2 }]),
      org: await person("org", [{}]),
    };
  }

  const patch = (actor: Actor, yardId: string, body: Json) => call(actor, "PATCH", `/api/v1/yards/${yardId}`, body);
  const create = async (actor: Actor, branchId: string, body: Json) => {
    const group = await admin.yardGroup.create({ data: { tenant_id: actor.tenantId, name: `Grupo ${randomUUID()}` } });
    // O restrito só cria pátio em grupo que ele já alcança: o grupo recebe os pátios que a filial já tem.
    await admin.yard.updateMany({ where: { tenant_id: actor.tenantId, branch_id: branchId }, data: { yard_group_id: group.id } });
    return call(actor, "POST", "/api/v1/yards", { branch_id: branchId, yard_group_id: group.id, name: `Novo ${randomUUID().slice(0, 6)}`, address: "Rua 2", city_ibge_code: "3550308", zip_code: "01001000", timezone: "America/Sao_Paulo", ...body });
  };

  async function accountOf(yardId: string): Promise<string | null> {
    const rows = (await admin.$queryRawUnsafe(`SELECT financial_account_id::text AS id FROM yards WHERE id = $1::uuid`, yardId)) as Array<{ id: string | null }>;
    return rows[0]!.id;
  }
  async function yardCount(tenantId: string): Promise<number> {
    return ((await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM yards WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>)[0]!.n;
  }
  async function changes(tenantId: string): Promise<Array<{ actor: string; yard: string; metadata: Json }>> {
    return admin.$queryRawUnsafe(
      `SELECT actor_user_id::text AS actor, entity_id AS yard, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = '${ACTION}' ORDER BY created_at, id`,
      tenantId,
    );
  }

  /** Espera, pelo catálogo do banco e sem relógio, a instrução marcada ficar presa numa trava; `false` se o pedido acabou antes. */
  async function blockedOn(marker: string, pending: Promise<unknown>): Promise<boolean> {
    let done = false;
    void pending.finally(() => {
      done = true;
    });
    while (!done) {
      const rows = (await admin.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%' || $1 || '%' AND pid <> pg_backend_pid()`,
        marker,
      )) as Array<{ n: number }>;
      if (rows[0]!.n > 0) return true;
      await new Promise((resolve) => setImmediate(resolve));
    }
    return false;
  }

  async function replaceScopes(actor: Actor, by: Actor, yardIds: readonly string[]): Promise<void> {
    const { PrismaUserAccessScopeStore } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
    await new PrismaUserAccessScopeStore(role!.client).replace({
      tenantId: actor.tenantId,
      userId: actor.userId,
      actorUserId: by.userId,
      actor: jwtFixtureActor(by.tenantId, by.userId),
      scopes: yardIds.map((resourceId) => ({ scopeType: "YARD" as const, resourceId })),
    });
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS e o app real no modo prisma", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    role = await createEphemeralRole(admin, connectionString!);
    const [posture] = (await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  // D-DONO-0101-UM-CAIXA-POR-PATIO: a troca não pode contornar o caixa aberto.
  test("T-PC-10 caixa aberto recusa troca de conta sem gravar nenhum campo nem auditoria", async () => {
    const w = await seedWorld("t10");
    await admin.tenant.update({ where: { id: w.tenantId }, data: { modules: ["patios", "finance"] } });
    const opened = await call(w.org, "POST", "/api/v1/yard-cash-sessions/open", { yard_id: w.p1, opening_amount: "0.00" });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    const before = await admin.yard.findUniqueOrThrow({ where: { id: w.p1 } });
    const auditBefore = await changes(w.tenantId);
    const cashBefore = await admin.financialCashSession.findMany({ where: { tenant_id: w.tenantId, yard_id: w.p1 }, orderBy: { id: "asc" } });
    for (const field of ["financial_account_id", "financialAccountId"]) {
      const reply = await patch(w.org, w.p1, { [field]: w.livre, name: "Não deve gravar" });
      assert.equal(reply.status, 409, JSON.stringify(reply.body));
      assert.deepEqual(reply.body.error, {
        code: "YARD_ACCOUNT_IN_USE", reason: "yard_account_in_use",
        message: "Feche o caixa deste pátio antes de trocar a conta.",
      });
      assert.deepEqual(await admin.yard.findUniqueOrThrow({ where: { id: w.p1 } }), before, "409 não grava nem nome nem conta");
      assert.deepEqual(await changes(w.tenantId), auditBefore, "409 não grava auditoria");
      assert.deepEqual(await admin.financialCashSession.findMany({ where: { tenant_id: w.tenantId, yard_id: w.p1 }, orderBy: { id: "asc" } }), cashBefore);
    }
    assert.equal((await patch(w.org, w.p1, { financial_account_id: w.c1 })).status, 200, "reenviar a mesma conta continua permitido");
    const closed = await call(w.org, "POST", `/api/v1/yard-cash-sessions/${opened.body.data.id}/close`, { counted_amount: "0.00" });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal((await patch(w.org, w.p1, { financial_account_id: w.livre })).status, 200, "após fechar, a troca é permitida");
    assert.equal(await accountOf(w.p1), w.livre);
    assert.equal((await changes(w.tenantId)).length, auditBefore.length + 1);
  });

  test("T-PC-01 restrito não liga conta que não é de um pátio dele", async () => {
    const w = await seedWorld("t01");
    const alheias: Array<[string, string]> = [
      ["conta do pátio 2", w.c2],
      ["conta sem pátio", w.livre],
      ["conta inativa sem pátio", w.inativa],
      ["conta de outra organização", w.cb],
      ["conta desconhecida", randomUUID()],
    ];
    const before = await yardCount(w.tenantId);
    for (const [label, accountId] of alheias) {
      for (const extra of [{}, { confirm_shared_account: true }]) {
        const edited = await patch(w.r1, w.p1, { financial_account_id: accountId, phone: "11999990000", ...extra });
        assert.deepEqual(edited, { status: 400, body: INVALID_ACCOUNT }, `editar · ${label}: ${JSON.stringify(edited)}`);
        const created = await create(w.rf2, w.f2, { financialAccountId: accountId, ...extra });
        assert.deepEqual(created, { status: 400, body: INVALID_ACCOUNT }, `criar · ${label}: ${JSON.stringify(created)}`);
      }
    }
    assert.equal(await accountOf(w.p1), w.c1, "o pátio segue com a conta dele");
    assert.equal(await yardCount(w.tenantId), before, "nenhum pátio nasceu");
    assert.deepEqual(await changes(w.tenantId), []);
    const [row] = (await admin.$queryRawUnsafe(`SELECT phone FROM yards WHERE id = $1::uuid`, w.p1)) as Array<{ phone: string | null }>;
    assert.equal(row!.phone, null, "a recusa desfaz o pedido inteiro");

    for (const [label, yardId] of [["pátio alheio", w.p2], ["pátio de outra organização", w.pb]] as const) {
      const reply = await patch(w.r1, yardId, { financial_account_id: w.c1, confirm_shared_account: true });
      assert.equal(reply.status, 404, `${label}: ${JSON.stringify(reply.body)}`);
    }
    assert.equal(await accountOf(w.pb), w.cb);
  });

  test("T-PC-02 restrito não retira a conta, e usa a de outro pátio dele", async () => {
    const w = await seedWorld("t02");
    await admin.yard.updateMany({ where: { tenant_id: w.tenantId, id: { in: [w.p1, w.p2] } }, data: { active: false } });
    for (const body of [{ financial_account_id: null }, { financialAccountId: null }, { financial_account_id: "" }]) {
      const reply = await patch(w.r1, w.p1, body);
      assert.equal(reply.status, 403, `${JSON.stringify(body)}: ${JSON.stringify(reply.body)}`);
      assert.equal(reply.body.error?.reason, "account_link_forbidden");
    }
    assert.equal(await accountOf(w.p1), w.c1);

    const linked = await patch(w.r13, w.p3, { financial_account_id: w.c1, confirm_shared_account: true });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(await accountOf(w.p3), w.c1);
    const created = await create(w.rf2, w.f2, { financial_account_id: w.c5, confirm_shared_account: true });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(await accountOf(created.body.data.id), w.c5);

    // Quem vê a organização inteira retira, nas duas grafias do campo.
    for (const [yardId, body] of [[w.p1, { financial_account_id: null }], [w.p2, { financialAccountId: null }]] as const) {
      const removed = await patch(w.org, yardId, body);
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
      assert.equal(await accountOf(yardId), null, `retirada por ${JSON.stringify(body)}`);
    }
  });

  test("T-PC-03 conta dividida pede confirmação sem revelar pátio alheio", async () => {
    const w = await seedWorld("t03");
    // C1 serve ao Pátio Um e ao Pátio Quatro; o Quatro é alheio ao restrito r13.
    await admin.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE id = $2::uuid`, w.c1, w.p4);

    const toOrg = await patch(w.org, w.p3, { financial_account_id: w.c1 });
    assert.equal(toOrg.status, 409, JSON.stringify(toOrg.body));
    assert.equal(toOrg.body.error.code, "YARD_ACCOUNT_SHARED");
    assert.equal(toOrg.body.error.reason, "shared_account_confirmation_required");
    assert.deepEqual(toOrg.body.error.details, { yardNames: ["Pátio Quatro", "Pátio Um"], yardCount: 2 });

    const toRestricted = await patch(w.r13, w.p3, { financial_account_id: w.c1 });
    assert.equal(toRestricted.status, 409, JSON.stringify(toRestricted.body));
    assert.deepEqual(toRestricted.body.error.details, { yardNames: ["Pátio Um"], hasYardsOutOfReach: true }, "sem nome nem quantidade do alheio");
    const text = JSON.stringify(toRestricted.body);
    for (const secret of ["Pátio Quatro", w.p4, AGENCY, ACCOUNT_NUMBER, "Caixa um"]) assert.ok(!text.includes(secret), `vazou ${secret}`);

    const createdWithout = await create(w.rf2, w.f2, { financial_account_id: w.c5 });
    assert.equal(createdWithout.status, 409, JSON.stringify(createdWithout.body));
    assert.deepEqual(createdWithout.body.error.details, { yardNames: ["Pátio Cinco"] }, "sem pátio alheio, sem o sinal");

    assert.equal(await accountOf(w.p3), null, "sem confirmação, nada muda");
    assert.deepEqual(await changes(w.tenantId), []);
    const confirmed = await patch(w.r13, w.p3, { financialAccountId: w.c1, confirmSharedAccount: true });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal((await changes(w.tenantId))[0]!.metadata.sharedAccount, true);
  });

  test("T-PC-03b duas pessoas ligam a mesma conta livre a dois pátios ao mesmo tempo: só uma passa sem confirmar", async () => {
    const w = await seedWorld("t03b");
    // A primeira troca fica aberta com a conta presa (a mesma trava da rota); a segunda chega e tem de esperar.
    let second!: Promise<Reply>;
    let waited = false;
    await role!.client.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, w.tenantId);
      await tx.$executeRawUnsafe(`SELECT id FROM financial_accounts WHERE id = $1::uuid FOR NO KEY UPDATE`, w.livre);
      await tx.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE id = $2::uuid`, w.livre, w.p3);
      second = patch(w.org, w.p4, { financial_account_id: w.livre });
      waited = await blockedOn("patio-conta account-lock", second);
    }, { timeout: 20_000 });
    const reply = await second;
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    assert.equal(waited, true, "a segunda esperou a primeira");
    assert.deepEqual(reply.body.error.details, { yardNames: ["Pátio Três"], yardCount: 1 });
    assert.equal(await accountOf(w.p4), null);

    // E pela rota, as duas de uma vez.
    for (let round = 0; round < 10; round += 1) {
      const livre = await newAccount(w.tenantId, `Livre ${round}`);
      const replies = await Promise.all([w.p3, w.p4].map((yardId) => patch(w.org, yardId, { financial_account_id: livre })));
      assert.deepEqual(replies.map((item) => item.status).sort(), [200, 409], `rodada ${round}: ${JSON.stringify(replies)}`);
    }
  });

  test("T-PC-04 a troca e o registro nascem juntos", async () => {
    const w = await seedWorld("t04");
    await admin.yard.update({ where: { id: w.p1 }, data: { active: false } });
    const changed = await patch(w.org, w.p1, { financial_account_id: w.livre });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const created = await create(w.org, w.f1, { financial_account_id: w.c1 });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const removed = await patch(w.org, w.p1, { financial_account_id: null });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const rows = await changes(w.tenantId);
    assert.deepEqual(rows, [
      { actor: w.org.userId, yard: w.p1, metadata: { previousAccountId: w.c1, newAccountId: w.livre, sharedAccount: false } },
      { actor: w.org.userId, yard: created.body.data.id, metadata: { previousAccountId: null, newAccountId: w.c1, sharedAccount: false } },
      { actor: w.org.userId, yard: w.p1, metadata: { previousAccountId: w.livre, newAccountId: null, sharedAccount: false } },
    ]);
    const text = JSON.stringify(rows);
    for (const secret of [AGENCY, ACCOUNT_NUMBER, "Caixa"]) assert.ok(!text.includes(secret), `o registro levou ${secret}`);

    // Registro derrubado por gatilho, só desta organização e só desta ação: a troca não acontece.
    const name = `grvpc_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await admin.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'registro indisponivel'; END $$`);
    try {
      await admin.$executeRawUnsafe(
        `CREATE TRIGGER ${name} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.tenant_id = '${w.tenantId}'::uuid AND NEW.action = '${ACTION}') EXECUTE FUNCTION ${name}()`,
      );
      const before = await yardCount(w.tenantId);
      const edited = await patch(w.org, w.p2, { financial_account_id: w.livre });
      assert.ok(edited.status >= 400, `editar sem registro: ${edited.status} ${JSON.stringify(edited.body)}`);
      const born = await create(w.org, w.f1, { financial_account_id: w.livre });
      assert.ok(born.status >= 400, `criar sem registro: ${born.status} ${JSON.stringify(born.body)}`);
      assert.equal(await accountOf(w.p2), w.c2, "sem registro, sem troca");
      assert.equal(await yardCount(w.tenantId), before, "sem registro, sem pátio novo");
    } finally {
      await admin.$executeRawUnsafe(`DROP FUNCTION ${name}() CASCADE`);
    }
    assert.equal((await changes(w.tenantId)).length, 3);
  });

  test("T-PC-05 o que já funcionava continua", async () => {
    const w = await seedWorld("t05");
    const phone = await patch(w.r1, w.p1, { phone: "11988887777", financial_account_id: w.c1 });
    assert.equal(phone.status, 200, `telefone reenviando a mesma conta: ${JSON.stringify(phone.body)}`);
    const noAccount = await patch(w.r1, w.p1, { phone: "11988886666" });
    assert.equal(noAccount.status, 200, JSON.stringify(noAccount.body));
    assert.equal(await accountOf(w.p1), w.c1, "sem o campo, a conta fica");
    const plain = await create(w.rf2, w.f2, {});
    // F16 — o pátio novo só nasce com a conta; sem ela, a recusa não grava pátio nem registro.
    assert.equal(plain.status, 422, `pátio sem conta: ${JSON.stringify(plain.body)}`);
    assert.equal(plain.body.error?.reason, "yard_incomplete");
    assert.deepEqual(await changes(w.tenantId), [], "sem troca, sem registro");

    const inactive = await patch(w.org, w.p1, { financial_account_id: w.inativa });
    assert.equal(inactive.status, 422, JSON.stringify(inactive.body));
    assert.equal(inactive.body.error?.reason, "financial_account_inactive");
    const unknown = await patch(w.org, w.p1, { financial_account_id: w.cb });
    assert.deepEqual(unknown, { status: 400, body: INVALID_ACCOUNT }, "conta de outra organização, para quem vê a organização inteira");

    // A quitação do balcão: antes da troca entra na conta antiga; depois, só na nova.
    const profile = await newProfile(w.tenantId);
    const settle = (processId: string, accountId: string) =>
      call(w.r1, "POST", `/api/v1/impound-processes/${processId}/charges/settle`, {
        account_id: accountId,
        payment_method: "card",
        amount: "40.00",
        client_action_id: randomUUID(),
      });
    const charged = async () => {
      const processId = await newProcess(w.tenantId, profile, w.p1);
      const charge = await call(w.org, "POST", `/api/v1/impound-processes/${processId}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
      assert.equal(charge.status, 201, JSON.stringify(charge.body));
      return processId;
    };
    const first = await settle(await charged(), w.c1);
    assert.equal(first.status, 200, `antes da troca: ${JSON.stringify(first.body)}`);
    const linked = await patch(w.org, w.p1, { financial_account_id: w.livre });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    const processId = await charged();
    const old = await settle(processId, w.c1);
    assert.equal(old.status, 400, `a conta antiga recusa: ${JSON.stringify(old.body)}`);
    assert.equal(old.body.error?.reason, "invalid_account_reference");
    const fresh = await settle(processId, w.livre);
    assert.equal(fresh.status, 200, `a conta nova recebe: ${JSON.stringify(fresh.body)}`);
    const settled = (await admin.$queryRawUnsafe(
      `SELECT account_id::text AS id, count(*)::int AS n FROM impound_manual_settlements WHERE tenant_id = $1::uuid GROUP BY 1`,
      w.tenantId,
    )) as Array<{ id: string; n: number }>;
    assert.deepEqual(new Map(settled.map((row) => [row.id, row.n])), new Map([[w.c1, 1], [w.livre, 1]]));
  });

  test("T-PC-06 concessão retirada no meio da troca", async () => {
    const w = await seedWorld("t06");
    // A troca passa pelo serviço com a concessão ainda viva e chega à trava da pessoa com a retirada aberta.
    let pending!: Promise<Reply>;
    let waited = false;
    await admin.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(`SELECT id FROM users WHERE id = $1::uuid FOR NO KEY UPDATE`, w.r13.userId);
      await tx.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE user_id = $1::uuid`, w.r13.userId);
      pending = patch(w.r13, w.p3, { financial_account_id: w.c1, confirm_shared_account: true });
      waited = await blockedOn("patio-conta scope-lock", pending);
    }, { timeout: 20_000 });
    const reply = await pending;
    assert.equal(reply.status, 404, JSON.stringify(reply.body));
    assert.equal(waited, true, "a troca esperou a retirada confirmar");
    assert.equal(await accountOf(w.p3), null, "conta igual");
    assert.deepEqual(await changes(w.tenantId), []);
  });

  test("T-PC-08 troca de conta e troca de concessões ao mesmo tempo terminam as duas", async () => {
    const w = await seedWorld("t08");
    // Ordem que travaria com FOR UPDATE: a concessão prende a pessoa; a troca prende o pátio e espera a pessoa; a concessão
    // consulta o pátio pela chave estrangeira.
    let pending!: Promise<Reply>;
    await admin.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(`SELECT id FROM users WHERE id = $1::uuid FOR NO KEY UPDATE`, w.r13.userId);
      pending = patch(w.r13, w.p3, { financial_account_id: w.c1, confirm_shared_account: true });
      assert.equal(await blockedOn("patio-conta scope-lock", pending), true, "a troca espera a pessoa com o pátio preso");
      await tx.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE user_id = $1::uuid`, w.r13.userId);
      await tx.$executeRawUnsafe(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
         SELECT $1::uuid, $2::uuid, 'YARD', unnest(ARRAY[$3, $4]::uuid[]), $2::uuid, $2::uuid`,
        w.tenantId,
        w.r13.userId,
        w.p1,
        w.p3,
      );
    }, { timeout: 20_000 });
    const crossed = await pending;
    assert.equal(crossed.status, 200, JSON.stringify(crossed.body));

    // 30 rodadas nos dois sentidos, pelo código de produção dos dois lados.
    for (let round = 0; round < 30; round += 1) {
      await admin.$executeRawUnsafe(`UPDATE yards SET financial_account_id = NULL WHERE id = $1::uuid`, w.p3);
      const change = () => patch(w.r13, w.p3, { financial_account_id: w.c1, confirm_shared_account: true });
      const scopes = () => replaceScopes(w.r13, w.org, [w.p1, w.p3]).then(() => undefined);
      const first = round % 2 === 0 ? change() : undefined;
      const replaced = scopes();
      const [reply] = await Promise.all([first ?? change(), replaced]);
      assert.equal(reply.status, 200, `rodada ${round}: ${JSON.stringify(reply.body)}`);
      assert.equal(await accountOf(w.p3), w.c1, `rodada ${round}`);
    }
  });

  test("T-PC-09 conta sem conferência não grava", async () => {
    const w = await seedWorld("t09");
    await admin.yard.update({ where: { id: w.p1 }, data: { active: false } });
    const { RlsPrismaYardRepository } = await import("../src/modules/yard/yard-prisma.repository.js");
    const repository = new RlsPrismaYardRepository(role!.client);
    const refused = (error: any) => error?.reason === "account_check_missing" && error?.statusCode === 500;
    await assert.rejects(() => repository.updateYard({ tenantId: w.tenantId, yardId: w.p1, financialAccountId: w.c2 }), refused);
    await assert.rejects(() => repository.updateYard({ tenantId: w.tenantId, yardId: w.p1, financialAccountId: null }), refused);
    await assert.rejects(
      () => repository.createYard({ tenantId: w.tenantId, branchId: w.f1, name: "Direto", address: "Rua 3", timezone: "America/Sao_Paulo", financialAccountId: w.c2 }),
      refused,
    );
    assert.equal(await accountOf(w.p1), w.c1);
    assert.equal(await yardCount(w.tenantId), 5);
    const plain = await repository.updateYard({ tenantId: w.tenantId, yardId: w.p1, name: "Pátio Um-A" });
    assert.equal(plain?.name, "Pátio Um-A", "sem a conta no pedido, a gravação direta segue");

    // Pela rota, criar e editar sempre conferem, nas duas grafias do campo.
    for (const field of ["financial_account_id", "financialAccountId"]) {
      assert.equal((await patch(w.r1, w.p1, { [field]: w.c2 })).status, 400, `editar por ${field}`);
      assert.equal((await create(w.rf2, w.f2, { [field]: w.c2 })).status, 400, `criar por ${field}`);
    }
  });
}

// Limpeza por organização: toda tabela com `tenant_id` uuid, com os gatilhos e as FKs suspensos só nesta transação.
async function purgeTenants(admin: any, tenantIds: readonly string[]): Promise<void> {
  const tables = (await admin.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid'
        AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')`,
  )) as Array<{ table_name: string }>;
  await admin.$transaction(async (tx: any) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
    for (const { table_name } of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    }
    await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, tenantIds);
  }, { timeout: 60_000 });
}

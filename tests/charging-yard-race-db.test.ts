import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M03-03r (fatia 03r, R3) — o recorte de pátio decidido DENTRO da transação do ato de cobrança, sob
// interleaving determinístico, no PostgreSQL real e sob papel efêmero NOSUPERUSER NOBYPASSRLS.
//
// O ato passa pelo portão (R2) e fica preso num gancho de teste ANTES da unidade; o outro ato real confirma
// (`moveSpotAtomic` X→Y, ou `PrismaUserAccessScopeStore.replace` que tira o pátio X do ator); só então o teste solta.
// A guarda da transação tem de recusar com o 404 uniforme e nada pode ter sido gravado. Nenhum relógio decide ordem:
// cada barreira é uma Promise liberada pelo teste, e as esperas de trava são observadas em `pg_stat_activity`.
//   T-R3-DB-01..10 — os cinco atos de escrita (manual, item, remoção, quitação, entrada; a entrada com itens e isenta)
//     depois de mover o processo de pátio e depois de revogar o pátio do ator;
//   T-R3-DB-11 — a revogação espera a trava do ator (o ato está aberto com o ator FOR SHARE);
//   T-R3-DB-12 — replay da mesma chave depois da revogação (sequencial: remoção, quitação, entrada; concorrente pelo
//     perdedor do erro de duplicidade: remoção e quitação);
//   T-R3-DB-13..15 — ledger, memória de cálculo e comentário depois da perda do pátio;
//   T-R3-DB-16..20 — os cinco atos autorizados preservam dinheiro, estado, evento e idempotência;
//   T-R3-DB-21 — duas substituições cruzadas de escopo não se travam (sem 40P01).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { createEphemeralRole, jwtFixtureActor, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { abrirCaixa } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;
const PERMISSIONS = [
  "charging:create",
  "charging:entry_items",
  "charging:read",
  "charging:project",
  "charging:settle",
  "impound:read",
  "impound:transition",
  "screen:impound_charges",
  "screen:impound_settlement",
  "screen:financial_receipt_detail",
].join(",");

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; body: Json };

// Barreira de uma volta: `reached` resolve quando o ato chega ao ponto; o ato só segue quando o teste chama `release`.
type Barrier = { readonly reached: Promise<void>; release(): void };
// O ato que termina sem chegar ao ponto da barreira derruba o teste com a resposta (nunca fica pendurado).
async function reachedOrFailed(gate: Barrier, act: Promise<Reply>, label: string): Promise<void> {
  await Promise.race([
    gate.reached,
    act.then((reply) => {
      throw new Error(`${label} terminou sem chegar à barreira: ${reply.status} ${JSON.stringify(reply.body)}`);
    }),
  ]);
}

type Arm = { readonly userId: string; readonly processId?: string; readonly hit: () => void; readonly released: Promise<void> };

function barrier(userId: string, processId?: string): { arm: Arm; gate: Barrier } {
  let hit!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    hit = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { arm: { userId, processId, hit, released }, gate: { reached, release } };
}

if (!connectionString) {
  test("B-LEG-M03-03r · corrida do recorte de pátio exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let rawServer: Server | undefined;
  let baseUrl = "";
  let rawBaseUrl = "";
  const tenants: string[] = [];
  let hooks: any;
  let impoundRepo: any;
  let scopeStore: any;
  let customService: unknown;

  // Ganchos armados pelo teste (uma volta cada).
  let gateArm: Arm | undefined;
  let lockArm: Arm | undefined;
  let duplicateArm: Arm | undefined;

  after(async () => {
    hooks?.setChargeScopeHooksForTests({});
    for (const s of [server, rawServer]) if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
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

  async function request(base: string, actor: Actor, method: string, route: string, body?: unknown): Promise<Reply> {
    const response = await fetch(base + route, {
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
  const call = (actor: Actor, method: string, route: string, body?: unknown) => request(baseUrl, actor, method, route, body);

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  type World = Awaited<ReturnType<typeof seedWorld>>;

  async function seedWorld(tag: string) {
    const slug = `m0303r-race-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial BR', 'BR') RETURNING id`, tenantId);
    const yard = (name: string) =>
      one(`INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1') RETURNING id`, tenantId, branch, name);
    const yardX = await yard("Pátio X");
    const yardY = await yard("Pátio Y");
    const area = (yardId: string) =>
      one(`INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES ($1::uuid, $2::uuid, 'BLOCK', 'Quadra') RETURNING id`, tenantId, yardId);
    const areaX = await area(yardX);
    const areaY = await area(yardY);
    const user = (name: string) =>
      one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
    const a1 = await user("a1");
    const ao = await user("ao");
    const grant = (userId: string, type: string, yardId?: string) =>
      admin.$executeRawUnsafe(
        yardId
          ? `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`
          : `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        type,
        ...(yardId ? [yardId] : []),
      );
    await grant(a1, "YARD", yardX);
    await grant(ao, "ORGANIZATION");
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const km = await one(
      `INSERT INTO service_catalog (tenant_id, name, free_allowance, is_active) VALUES ($1::uuid, 'Km rodado', 10::numeric, true) RETURNING id`,
      tenantId,
    );
    const removal = await one(
      `INSERT INTO service_catalog (tenant_id, name, custody_profile_id, is_active) VALUES ($1::uuid, 'Guincho', $2::uuid, true) RETURNING id`,
      tenantId,
      profile,
    );
    const table = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    for (const [serviceId, price, mode] of [
      [km, "2.50", "DISTANCE"],
      [removal, "125.50", "UNIT"],
    ]) {
      await admin.$executeRawUnsafe(
        `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tarifa', $4::numeric, 'test', $5)`,
        tenantId,
        table,
        serviceId,
        price,
        mode,
      );
    }
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Caixa', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    // B-GRV-PATIO-INTEGRACOES (fixture): a baixa só entra na conta CADASTRADA do pátio; os dois pátios usam a conta do
    // mundo, para os atos de quitação desta suíte seguirem decidindo só pelo recorte.
    await admin.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account, tenantId);
    await abrirCaixa(admin, tenantId, account); // B-J4: receber em dinheiro exige caixa (D-DONO-2212-CINCO, item 3)
    return { tenantId, yardX, yardY, areaX, areaY, profile, km, removal, account, a1: { tenantId, userId: a1 }, ao: { tenantId, userId: ao } };
  }

  // Processo no pátio X, ocupando uma vaga de X pelo caminho real (assignSpotAtomic), com uma vaga livre em Y para a
  // troca de pátio (moveSpotAtomic X→Y).
  async function newProcess(w: World): Promise<{ id: string; spotX: string; spotY: string }> {
    const id = await one(
      // A quitação de balcão (recibo v2) exige identificação completa: proprietário, placa, modelo e cor.
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, vehicle_model, vehicle_color, owner_name, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Modelo', 'Cinza', 'Proprietario Teste', 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
      w.tenantId,
      w.profile,
      w.yardX,
      `RAC${randomUUID().slice(0, 6).replace(/-/g, "").toUpperCase()}`,
    );
    const spot = (areaId: string) =>
      one(`INSERT INTO yard_spots (tenant_id, area_id, code) VALUES ($1::uuid, $2::uuid, $3) RETURNING id`, w.tenantId, areaId, `V-${randomUUID().slice(0, 8)}`);
    const spotX = await spot(w.areaX);
    const spotY = await spot(w.areaY);
    await impoundRepo.assignSpotAtomic({ tenantId: w.tenantId, processId: id, spotId: spotX, actorId: w.ao.userId, occurredAt: new Date() });
    return { id, spotX, spotY };
  }

  // A troca de pátio pela vaga está fechada. O que se mede aqui é a cobrança: o administrador do teste troca o pátio por
  // comando direto, com as mesmas travas e na mesma ordem (vagas, processo).
  const moveToY = (w: World, p: { id: string; spotX: string; spotY: string }) =>
    admin.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(`SELECT id FROM yard_spots WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [p.spotX, p.spotY]);
      await tx.$executeRawUnsafe(`UPDATE yard_spots SET status = 'FREE', current_process_id = NULL WHERE id = $1::uuid`, p.spotX);
      await tx.$executeRawUnsafe(`UPDATE yard_spots SET status = 'OCCUPIED', current_process_id = $2::uuid WHERE id = $1::uuid`, p.spotY, p.id);
      await tx.$executeRawUnsafe(`UPDATE impound_processes SET yard_id = $2::uuid WHERE id = $1::uuid AND tenant_id = $3::uuid`, p.id, w.yardY, w.tenantId);
    });
  const setA1Yard = (w: World, yardId: string) =>
    scopeStore.replace({ tenantId: w.tenantId, userId: w.a1.userId, actorUserId: w.ao.userId, actor: jwtFixtureActor(w.tenantId, w.ao.userId), scopes: [{ scopeType: "YARD", resourceId: yardId }] });

  const charges = (processId: string) => `/api/v1/impound-processes/${processId}/charges`;
  const manual = () => ({ kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  const item = (w: World) => ({ kind: "ADDITIONAL", serviceCatalogId: w.km, informedQuantity: "12.00" });
  const settleBody = (w: World, key = randomUUID()) => ({ account_id: w.account, payment_method: "cash", amount: "40.00", client_action_id: key });

  async function seedCharge(w: World, processId: string, actor: Actor = w.ao): Promise<void> {
    const created = await call(actor, "POST", charges(processId), manual());
    assert.equal(created.status, 201, `semente: cobrança: ${JSON.stringify(created.body)}`);
  }

  async function counts(tenantId: string): Promise<Record<string, number>> {
    const tables = [
      "process_charges",
      "process_charge_comments",
      "impound_manual_settlements",
      "impound_manual_settlement_lines",
      "charge_entry_receipts",
      "custody_events",
      "financial_titles",
      "financial_entries",
      "audit_logs",
    ];
    const result: Record<string, number> = {};
    for (const table of tables) {
      const [row] = (await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>;
      result[table] = row!.n;
    }
    return result;
  }

  // Ato de A1 preso depois do portão; `interfere` confirma o outro ato real; o teste solta e devolve a resposta e o
  // delta das tabelas do ato (medido DEPOIS da interferência, para a troca de pátio não contar como escrita do ato).
  async function afterGate(
    w: World,
    processId: string,
    act: () => Promise<Reply>,
    interfere: () => Promise<unknown>,
  ): Promise<{ reply: Reply; before: Record<string, number>; after: Record<string, number> }> {
    const { arm, gate } = barrier(w.a1.userId, processId);
    gateArm = arm;
    const pending = act();
    await reachedOrFailed(gate, pending, "o ato");
    await interfere();
    const before = await counts(w.tenantId);
    gate.release();
    const reply = await pending;
    return { reply, before, after: await counts(w.tenantId) };
  }

  function assertRefused(label: string, outcome: { reply: Reply; before: Record<string, number>; after: Record<string, number> }) {
    assert.equal(outcome.reply.status, 404, `${label}: ${outcome.reply.status} ${JSON.stringify(outcome.reply.body)}`);
    assert.equal(outcome.reply.body.error?.reason, "process_not_found", `${label}: ${JSON.stringify(outcome.reply.body)}`);
    assert.deepEqual(outcome.after, outcome.before, `${label}: nenhuma linha nova em nenhuma tabela do ato`);
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, o app real e os ganchos de interleaving", async () => {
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

    // App só com o roteador da cobrança, para o caso do perdedor da chave duplicada (serviço injetado por caso).
    const [{ default: express }, { createChargeRouter }] = await Promise.all([import("express"), import("../src/modules/charging/charge.routes.js")]);
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createChargeRouter(async () => customService as any));
    app.use((error: any, _request: unknown, response: any, _next: unknown) => {
      response.status(error?.statusCode ?? 500).json({ error: { code: error?.code, reason: error?.reason ?? "internal_error", message: error?.message } });
    });
    rawServer = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => rawServer!.once("listening", resolve));
    rawBaseUrl = `http://127.0.0.1:${(rawServer.address() as AddressInfo).port}`;

    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { PrismaUserAccessScopeStore } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
    impoundRepo = new RlsPrismaImpoundRepository(role.client);
    scopeStore = new PrismaUserAccessScopeStore(role.client);

    hooks = await import("../src/modules/charging/charge.process-access.js");
    hooks.setChargeScopeHooksForTests({
      // afterPreGateBeforeUnit: o leitor real do portão decide; o ato aprovado fica preso até o teste soltar.
      processReader: async (actor: Actor, processId: string) => {
        const result = await hooks.impoundChargeProcessReader(actor, processId);
        const arm = gateArm;
        if (arm && arm.userId === actor.userId && arm.processId === processId) {
          gateArm = undefined;
          arm.hit();
          await arm.released;
        }
        return result;
      },
      afterScopeLockInTx: async (actor: Actor) => {
        const arm = lockArm;
        if (arm && arm.userId === actor.userId) {
          lockArm = undefined;
          arm.hit();
          await arm.released;
        }
      },
      beforeDuplicateReplay: async (_operation: string, actor: Actor, processId: string) => {
        const arm = duplicateArm;
        if (arm && arm.userId === actor.userId && arm.processId === processId) {
          duplicateArm = undefined;
          arm.hit();
          await arm.released;
        }
      },
    });
  });

  // ── T-R3-DB-01..10: os cinco atos de escrita, depois de mover o processo e depois de revogar o pátio ──────────────
  type WriteAct = { readonly id: [string, string]; readonly label: string; prepare?(w: World, processId: string): Promise<void>; run(w: World, processId: string): Promise<Reply> };
  const WRITES: readonly WriteAct[] = [
    { id: ["01", "02"], label: "POST manual", run: (w, p) => call(w.a1, "POST", charges(p), manual()) },
    { id: ["03", "04"], label: "POST item", run: (w, p) => call(w.a1, "POST", charges(p), item(w)) },
    { id: ["05", "06"], label: "POST removal", run: (w, p) => call(w.a1, "POST", `${charges(p)}/removal`, { client_action_id: randomUUID() }) },
    {
      id: ["07", "08"],
      label: "POST settle",
      prepare: (w, p) => seedCharge(w, p),
      run: (w, p) => call(w.a1, "POST", `${charges(p)}/settle`, settleBody(w)),
    },
  ];

  for (const act of WRITES) {
    test(`T-R3-DB-${act.id[0]} ${act.label}: processo movido de pátio depois do portão dá 404 e não grava`, async () => {
      const w = await seedWorld(`w${act.id[0]}`);
      const p = await newProcess(w);
      await act.prepare?.(w, p.id);
      assertRefused(act.label, await afterGate(w, p.id, () => act.run(w, p.id), () => moveToY(w, p)));
    });
    test(`T-R3-DB-${act.id[1]} ${act.label}: pátio revogado depois do portão dá 404 e não grava`, async () => {
      const w = await seedWorld(`w${act.id[1]}`);
      const p = await newProcess(w);
      await act.prepare?.(w, p.id);
      assertRefused(act.label, await afterGate(w, p.id, () => act.run(w, p.id), () => setA1Yard(w, w.yardY)));
    });
  }

  const entry = (w: World, withItems: boolean) =>
    withItems ? { clientActionId: randomUUID(), items: [item(w)] } : { clientActionId: randomUUID(), exemptionReason: "Isento por convênio" };
  for (const [id, label, interfere] of [
    ["09", "processo movido de pátio", (w: World, p: { id: string; spotX: string; spotY: string }) => moveToY(w, p)],
    ["10", "pátio revogado", (w: World) => setA1Yard(w, w.yardY)],
  ] as const) {
    for (const [subcase, withItems] of [
      ["com itens", true],
      ["isenta (zero item)", false],
    ] as const) {
      test(`T-R3-DB-${id} POST entry (${subcase}): ${label} depois do portão dá 404 e não grava`, async () => {
        const w = await seedWorld(`e${id}`);
        const p = await newProcess(w);
        const outcome = await afterGate(
          w,
          p.id,
          () => call(w.a1, "POST", `/api/v1/impound-processes/${p.id}/entry-charges`, entry(w, withItems)),
          () => interfere(w, p),
        );
        assertRefused(`entrada ${subcase}`, outcome);
      });
    }
  }

  // ── T-R3-DB-11: a revogação espera a trava do ator ─────────────────────────────────────────────────────────────
  test("T-R3-DB-11 a revogação espera o ato aberto com o ator travado (ordem linear)", async () => {
    const w = await seedWorld("lock");
    const p = await newProcess(w);
    const { arm, gate } = barrier(w.a1.userId);
    lockArm = arm;
    const pending = call(w.a1, "POST", charges(p.id), manual());
    await reachedOrFailed(gate, pending, "o ato"); // guarda decidida, ator FOR SHARE, nada escrito ainda
    let replaced = false;
    const revocation = setA1Yard(w, w.yardY).then(() => {
      replaced = true;
    });
    // A troca tem de ficar ESPERANDO a trava do ator enquanto o ato está aberto (observado no catálogo, sem relógio).
    let waiting = false;
    for (let round = 0; round < 500 && !waiting; round += 1) {
      assert.equal(replaced, false, "a revogação confirmou com o ato aberto (não esperou a trava do ator)");
      const rows = (await admin.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%recorte-patio-03r scope-replace%'`,
      )) as Array<{ n: number }>;
      waiting = rows[0]!.n > 0;
      if (!waiting) await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(waiting, true, "a revogação não ficou esperando a trava do ator");
    assert.equal(replaced, false);
    gate.release();
    const reply = await pending;
    await revocation;
    // O ato decidiu com a concessão anterior e confirmou; a revogação veio depois dele.
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.equal(replaced, true);
    const after = await call(w.a1, "POST", charges(p.id), manual());
    assert.equal(after.status, 404, "depois da revogação, o próximo ato é recusado");
  });

  // ── T-R3-DB-12: replay da mesma chave depois da revogação ─────────────────────────────────────────────────────
  // O replay da entrada relê as linhas do banco: `capReached` sai `null` em vez do `false` calculado na criação (forma
  // anterior a esta fatia, fora do escopo dela). A comparação fica no dinheiro e na identidade do ato.
  const entryMoney = (body: Json) => ({
    exempt: body.data.exempt,
    charges: (body.data.charges as Json[]).map((charge) => ({
      id: charge.id,
      kind: charge.kind,
      quantity: charge.quantity,
      unitAmount: charge.unitAmount,
      totalAmount: charge.totalAmount,
      currency: charge.currency,
    })),
  });
  const without = (body: Json, key: string) => {
    const copy = { ...body.data };
    delete copy[key];
    return copy;
  };

  test("T-R3-DB-12 remoção: replay da mesma chave depois da revogação dá 404; com o acesso de volta, o mesmo recibo", async () => {
    const w = await seedWorld("rp-rem");
    const p = await newProcess(w);
    const key = randomUUID();
    const first = await call(w.a1, "POST", `${charges(p.id)}/removal`, { client_action_id: key });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    await setA1Yard(w, w.yardY);
    const before = await counts(w.tenantId);
    const revoked = await call(w.a1, "POST", `${charges(p.id)}/removal`, { client_action_id: key });
    assert.equal(revoked.status, 404, JSON.stringify(revoked.body));
    assert.equal(revoked.body.error?.reason, "process_not_found");
    assert.deepEqual(await counts(w.tenantId), before);
    await setA1Yard(w, w.yardX);
    const replay = await call(w.a1, "POST", `${charges(p.id)}/removal`, { client_action_id: key });
    assert.equal(replay.status, first.status);
    assert.deepEqual(replay.body, first.body, "replay byte-idêntico, sem dupla contagem");
  });

  test("T-R3-DB-12 quitação: replay da mesma chave depois da revogação dá 404; com o acesso de volta, o mesmo recibo", async () => {
    const w = await seedWorld("rp-set");
    const p = await newProcess(w);
    await seedCharge(w, p.id);
    const body = settleBody(w);
    const first = await call(w.a1, "POST", `${charges(p.id)}/settle`, body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await setA1Yard(w, w.yardY);
    const before = await counts(w.tenantId);
    const revoked = await call(w.a1, "POST", `${charges(p.id)}/settle`, body);
    assert.equal(revoked.status, 404, JSON.stringify(revoked.body));
    assert.deepEqual(await counts(w.tenantId), before);
    await setA1Yard(w, w.yardX);
    const replay = await call(w.a1, "POST", `${charges(p.id)}/settle`, body);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.data.replayed, true);
    assert.deepEqual(without(replay.body, "replayed"), without(first.body, "replayed"), "o mesmo recibo");
    const conflict = await call(w.a1, "POST", `${charges(p.id)}/settle`, { ...body, payment_method: "pix" });
    assert.equal(conflict.status, 409, "corpo diverso com a mesma chave");
  });

  test("T-R3-DB-12 entrada: replay da mesma chave depois da revogação dá 404; com o acesso de volta, o mesmo recibo", async () => {
    const w = await seedWorld("rp-ent");
    const p = await newProcess(w);
    const body = entry(w, true);
    const route = `/api/v1/impound-processes/${p.id}/entry-charges`;
    const first = await call(w.a1, "POST", route, body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    await setA1Yard(w, w.yardY);
    const before = await counts(w.tenantId);
    const revoked = await call(w.a1, "POST", route, body);
    assert.equal(revoked.status, 404, JSON.stringify(revoked.body));
    assert.deepEqual(await counts(w.tenantId), before);
    await setA1Yard(w, w.yardX);
    const replay = await call(w.a1, "POST", route, body);
    assert.equal(replay.body.data.idempotentReplay, true, JSON.stringify(replay.body));
    assert.deepEqual(entryMoney(replay.body), entryMoney(first.body), "o mesmo recibo");
  });

  // Subcaso CONCORRENTE (E-4): duas requisições com a mesma chave. Pelos runners reais o perdedor nunca chega ao erro
  // de duplicidade (a trava do processo o serializa e ele acha o vencedor dentro da unidade); o runner envoltório
  // delega o vencedor ao runner real e faz o perdedor terminar como o runner Prisma termina no P2002 — com o MESMO
  // tipo de erro —, depois do commit do vencedor. O gancho segura o perdedor entre o erro e a releitura do vencedor.
  async function duplicateLoser(
    w: World,
    processId: string,
    route: string,
    body: Json,
    interfere: () => Promise<unknown>,
  ): Promise<{ winner: Reply; loser: Reply; before: Record<string, number>; after: Record<string, number> }> {
    const { arm, gate } = barrier(w.a1.userId, processId);
    duplicateArm = arm;
    // Qual das duas vira o perdedor depende de quem chega primeiro à unidade: o perdedor fica no gancho; o vencedor é
    // a que termina primeiro.
    const tagged = [0, 1].map((index) => request(rawBaseUrl, w.a1, "POST", route, body).then((reply) => ({ index, reply })));
    const failedEarly = Promise.race(tagged).then(({ reply }) => (reply.status >= 400 ? reply : new Promise<Reply>(() => undefined)));
    await reachedOrFailed(gate, failedEarly, "o vencedor");
    const first = await Promise.race(tagged);
    const winnerReply = first.reply;
    const loser = tagged[1 - first.index]!.then(({ reply }) => reply);
    await interfere();
    const before = await counts(w.tenantId);
    gate.release();
    const loserReply = await loser;
    return { winner: winnerReply, loser: loserReply, before, after: await counts(w.tenantId) };
  }

  async function buildService(kind: "removal" | "settle") {
    const charging = await import("../src/modules/charging/charge-prisma.repository.js");
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    const types = await import("../src/modules/charging/charge.types.js");
    const { createResolveTariff } = await import("../src/modules/tariffs/tariff-resolution.js");
    let first: Promise<unknown> | undefined;
    const loserAfterWinner = async (error: Error): Promise<never> => {
      await first!.catch(() => undefined);
      throw error;
    };
    const realRemoval = new charging.PrismaRemovalUnitRunner(role!.client);
    const realSettlement = new charging.PrismaSettlementUnitRunner(role!.client);
    const removal = {
      run: (tenantId: string, work: any) => {
        if (kind !== "removal") return realRemoval.run(tenantId, work);
        if (!first) return (first = realRemoval.run(tenantId, work));
        return loserAfterWinner(new types.RemovalDuplicateActionError());
      },
      peekRemoval: (tenantId: string, key: string) => realRemoval.peekRemoval(tenantId, key),
    };
    const settlement = {
      run: (tenantId: string, work: any) => {
        if (kind !== "settle") return realSettlement.run(tenantId, work);
        if (!first) return (first = realSettlement.run(tenantId, work));
        return loserAfterWinner(new types.ManualSettlementDuplicateActionError());
      },
      peekSettlement: (tenantId: string, actorUserId: string, key: string) => realSettlement.peekSettlement(tenantId, actorUserId, key),
      findSettlementById: (tenantId: string, id: string) => realSettlement.findSettlementById(tenantId, id),
    };
    return new ChargeService(
      new charging.RlsPrismaChargeRepository(role!.client),
      await createResolveTariff(),
      undefined,
      undefined,
      async () => settlement as any,
      undefined,
      async () => removal as any,
    );
  }

  for (const kind of ["removal", "settle"] as const) {
    test(`T-R3-DB-12 ${kind === "removal" ? "remoção" : "quitação"} CONCORRENTE (P2002): o perdedor revogado não recebe o recibo; com o acesso de volta, o mesmo`, async () => {
      const w = await seedWorld(`cc-${kind}`);
      const run = async (restore: boolean) => {
        const p = await newProcess(w);
        if (kind === "settle") await seedCharge(w, p.id);
        customService = await buildService(kind);
        const route = kind === "removal" ? `${charges(p.id)}/removal` : `${charges(p.id)}/settle`;
        const body = kind === "removal" ? { client_action_id: randomUUID() } : settleBody(w);
        const outcome = await duplicateLoser(w, p.id, route, body, async () => {
          await setA1Yard(w, w.yardY);
          if (restore) await setA1Yard(w, w.yardX);
        });
        assert.equal(outcome.winner.status, kind === "removal" ? 201 : 200, JSON.stringify(outcome.winner.body));
        return outcome;
      };
      const revoked = await run(false);
      assert.equal(revoked.loser.status, 404, `perdedor revogado: ${JSON.stringify(revoked.loser.body)}`);
      assert.equal(revoked.loser.body.error?.reason, "process_not_found");
      assert.deepEqual(revoked.after, revoked.before, "o perdedor não grava nada");
      await setA1Yard(w, w.yardX);
      const restored = await run(true);
      assert.equal(restored.loser.status, restored.winner.status, JSON.stringify(restored.loser.body));
      if (kind === "removal") {
        assert.deepEqual(restored.loser.body, restored.winner.body, "o recibo do vencedor, byte-idêntico");
      } else {
        assert.equal(restored.loser.body.data.replayed, true);
        assert.deepEqual(without(restored.loser.body, "replayed"), without(restored.winner.body, "replayed"), "o recibo do vencedor");
      }
      // O replay bem-sucedido é auditado pelo controlador (como hoje); dinheiro e ato, nenhuma linha nova.
      const money = (row: Record<string, number>) => ({ ...row, audit_logs: 0 });
      assert.deepEqual(money(restored.after), money(restored.before), "o replay não grava dinheiro");
    });
  }

  // ── T-R3-DB-13..15: leituras e comentário depois da perda do pátio ─────────────────────────────────────────────
  test("T-R3-DB-13 ledger: processo movido de pátio depois do portão dá 404 sem dinheiro", async () => {
    const w = await seedWorld("r13");
    const p = await newProcess(w);
    await seedCharge(w, p.id);
    const { reply } = await afterGate(w, p.id, () => call(w.a1, "GET", charges(p.id)), () => moveToY(w, p));
    assert.equal(reply.status, 404, JSON.stringify(reply.body));
    assert.equal(reply.body.error?.reason, "process_not_found");
    assert.equal(reply.body.items, undefined, "nenhuma linha do ledger na resposta");
  });

  test("T-R3-DB-14 memória de cálculo: pátio revogado depois do portão dá 404 sem dinheiro", async () => {
    const w = await seedWorld("r14");
    const p = await newProcess(w);
    await seedCharge(w, p.id);
    const { reply } = await afterGate(w, p.id, () => call(w.a1, "GET", `${charges(p.id)}/statement`), () => setA1Yard(w, w.yardY));
    assert.equal(reply.status, 404, JSON.stringify(reply.body));
    assert.equal(reply.body.error?.reason, "process_not_found");
    assert.equal(reply.body.total, undefined, "nenhum total na resposta");
    assert.equal(reply.body.lines, undefined, "nenhuma linha na resposta");
  });

  test("T-R3-DB-15 comentário: processo movido de pátio depois do portão dá 404 e não grava", async () => {
    const w = await seedWorld("r15");
    const p = await newProcess(w);
    assertRefused(
      "comentário",
      await afterGate(w, p.id, () => call(w.a1, "POST", `/api/v1/impound-processes/${p.id}/charge-comments`, { body: "Observação" }), () => moveToY(w, p)),
    );
  });

  // ── T-R3-DB-16..20: os atos autorizados preservam dinheiro, estado, evento e idempotência ──────────────────────
  async function statusOf(processId: string): Promise<string> {
    const [row] = (await admin.$queryRawUnsafe(`SELECT status FROM impound_processes WHERE id = $1::uuid`, processId)) as Array<{ status: string }>;
    return row!.status;
  }

  test("T-R3-DB-16 manual autorizado preserva valor, evento e estado", async () => {
    const w = await seedWorld("r16");
    const p = await newProcess(w);
    const before = await counts(w.tenantId);
    const reply = await call(w.a1, "POST", charges(p.id), manual());
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.equal(reply.body.data.totalAmount, "40.00");
    const after = await counts(w.tenantId);
    assert.equal(after.process_charges - before.process_charges, 1);
    assert.equal(after.custody_events - before.custody_events, 1);
    const [row] = (await admin.$queryRawUnsafe(`SELECT total_amount::text AS t FROM process_charges WHERE id = $1::uuid`, reply.body.data.id)) as Array<{ t: string }>;
    assert.equal(row!.t, "40.00");
    assert.equal(await statusOf(p.id), "ACTIVE_CUSTODY");
  });

  test("T-R3-DB-17 item autorizado preserva franquia e arredondamento (5.00; saldo 45.00)", async () => {
    const w = await seedWorld("r17");
    const p = await newProcess(w);
    const created = await call(w.a1, "POST", charges(p.id), item(w));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.totalAmount, "5.00", "12,00 km − franquia 10 × 2,50");
    await seedCharge(w, p.id, w.a1);
    const statement = await call(w.a1, "GET", `${charges(p.id)}/statement`);
    assert.equal(statement.status, 200, JSON.stringify(statement.body));
    assert.equal(statement.body.total, "45.00");
    assert.equal(statement.body.balance, "45.00");
    const [row] = (await admin.$queryRawUnsafe(`SELECT total_amount::text AS t FROM process_charges WHERE id = $1::uuid`, created.body.data.id)) as Array<{ t: string }>;
    assert.equal(row!.t, "5.00");
  });

  test("T-R3-DB-18 remoção autorizada preserva valor e idempotência", async () => {
    const w = await seedWorld("r18");
    const p = await newProcess(w);
    const other = await newProcess(w);
    const key = randomUUID();
    const before = await counts(w.tenantId);
    const first = await call(w.a1, "POST", `${charges(p.id)}/removal`, { client_action_id: key });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.totalAmount, "125.50");
    const replay = await call(w.a1, "POST", `${charges(p.id)}/removal`, { client_action_id: key });
    assert.deepEqual(replay, first, "replay idêntico");
    const after = await counts(w.tenantId);
    assert.equal(after.process_charges - before.process_charges, 1, "uma cobrança");
    assert.equal(after.custody_events - before.custody_events, 1, "um evento");
    const reused = await call(w.a1, "POST", `${charges(other.id)}/removal`, { client_action_id: key });
    assert.equal(reused.status, 409, JSON.stringify(reused.body));
    assert.equal(reused.body.error?.reason, "client_action_id_reused");
  });

  test("T-R3-DB-19 quitação autorizada preserva título, lançamento, estado e recibo", async () => {
    const w = await seedWorld("r19");
    const p = await newProcess(w);
    await seedCharge(w, p.id, w.a1);
    const body = settleBody(w);
    const before = await counts(w.tenantId);
    const first = await call(w.a1, "POST", `${charges(p.id)}/settle`, body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.data.settledTotal, "40.00");
    assert.equal(first.body.data.replayed, false);
    const after = await counts(w.tenantId);
    assert.equal(after.impound_manual_settlements - before.impound_manual_settlements, 1);
    assert.equal(after.financial_titles - before.financial_titles, 1);
    assert.ok(after.financial_entries - before.financial_entries >= 1);
    const replay = await call(w.a1, "POST", `${charges(p.id)}/settle`, body);
    assert.equal(replay.body.data.replayed, true);
    assert.deepEqual(without(replay.body, "replayed"), without(first.body, "replayed"));
    assert.deepEqual(await counts(w.tenantId), { ...after, audit_logs: (await counts(w.tenantId)).audit_logs }, "o replay não escreve dinheiro");
    assert.equal(await statusOf(p.id), "ACTIVE_CUSTODY");
  });

  // ── GRV-PI-11 (B-GRV-PATIO-INTEGRACOES, CA-05): a conta do pátio é lida sob a trava do pátio ────────────────────
  test("GRV-PI-11 troca concorrente da conta espera a baixa e a conta antiga recusa depois", async () => {
    const w = await seedWorld("pi11");
    const p = await newProcess(w);
    await seedCharge(w, p.id);
    const newAccount = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Caixa novo do pátio X', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      w.tenantId,
    );
    const { arm, gate } = barrier(w.a1.userId);
    lockArm = arm;
    const pending = call(w.a1, "POST", `${charges(p.id)}/settle`, settleBody(w));
    await reachedOrFailed(gate, pending, "a baixa"); // pátio FOR SHARE e conta lida; nada escrito ainda
    let updated = false;
    const update = admin
      .$executeRawUnsafe(
        `UPDATE yards SET financial_account_id = $1::uuid /* grv-pi-11 troca-conta */ WHERE tenant_id = $2::uuid AND id = $3::uuid`,
        newAccount,
        w.tenantId,
        w.yardX,
      )
      .then(() => {
        updated = true;
      });
    // A troca tem de ficar ESPERANDO a trava do pátio enquanto a baixa está aberta (observado no catálogo, sem relógio).
    let waiting = false;
    for (let round = 0; round < 500 && !waiting; round += 1) {
      assert.equal(updated, false, "a troca da conta confirmou com a baixa aberta (não esperou a trava do pátio)");
      const rows = (await admin.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%grv-pi-11 troca-conta%'`,
      )) as Array<{ n: number }>;
      waiting = rows[0]!.n > 0;
      if (!waiting) await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(waiting, true, "a troca da conta não ficou esperando a trava do pátio");
    assert.equal(updated, false);
    gate.release();
    const reply = await pending;
    await update;
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.data.settlement.accountId, w.account, "a baixa usou a conta lida sob a trava");
    assert.equal(updated, true);
    await abrirCaixa(admin, w.tenantId, newAccount); // B-J4: o caixa da conta nova

    // Depois da troca, a conta antiga recusa e nada é gravado; a nova passa.
    await seedCharge(w, p.id);
    const before = await counts(w.tenantId);
    const stale = await call(w.a1, "POST", `${charges(p.id)}/settle`, settleBody(w));
    assert.equal(stale.status, 400, JSON.stringify(stale.body));
    assert.equal(stale.body.error?.reason, "invalid_account_reference");
    assert.deepEqual(await counts(w.tenantId), before, "a conta antiga não grava nada");
    const fresh = await call(w.a1, "POST", `${charges(p.id)}/settle`, { ...settleBody(w), account_id: newAccount });
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  });

  test("T-R3-DB-20 composição de entrada autorizada preserva soma, evento e replay", async () => {
    const w = await seedWorld("r20");
    const p = await newProcess(w);
    const body = entry(w, true);
    const route = `/api/v1/impound-processes/${p.id}/entry-charges`;
    const before = await counts(w.tenantId);
    const first = await call(w.a1, "POST", route, body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual(
      first.body.data.charges.map((charge: Json) => charge.totalAmount),
      ["5.00"],
    );
    const after = await counts(w.tenantId);
    assert.equal(after.process_charges - before.process_charges, 1);
    assert.equal(after.charge_entry_receipts - before.charge_entry_receipts, 1);
    const replay = await call(w.a1, "POST", route, body);
    assert.equal(replay.body.data.idempotentReplay, true);
    assert.deepEqual(entryMoney(replay.body), entryMoney(first.body));
    const exempt = await newProcess(w);
    const exemptReply = await call(w.a1, "POST", `/api/v1/impound-processes/${exempt.id}/entry-charges`, entry(w, false));
    assert.equal(exemptReply.status, 201, JSON.stringify(exemptReply.body));
    assert.equal(exemptReply.body.data.exempt, true);
  });

  // ── T-R3-DB-21: substituições cruzadas de escopo não se travam ─────────────────────────────────────────────────
  test("T-R3-DB-21 substituições cruzadas de escopo (A→B × B→A) confirmam as duas, sem impasse", async () => {
    const w = await seedWorld("r21");
    const a = w.a1.userId;
    const b = w.ao.userId;
    // Preparo: os dois alcançam a empresa inteira antes e DEPOIS da troca do outro (cada um tem a empresa e um pátio, e o
    // outro tira só o pátio). Quem é reduzido a um pátio já não troca o alcance de quem alcança a empresa, e a segunda troca
    // seria recusada; aqui o assunto é só a fila das travas, com as duas gravando.
    await admin.$executeRawUnsafe(`UPDATE user_access_scopes SET scope_type = 'ORGANIZATION', yard_id = NULL WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, w.tenantId, a);
    for (const userId of [a, b]) {
      await admin.userAccessScope.create({ data: { tenant_id: w.tenantId, user_id: userId, scope_type: "YARD", yard_id: w.yardY, created_by: userId, updated_by: userId } });
    }
    // A transação externa segura o mutex da organização. O segundo pedido entra apenas depois de o primeiro
    // já estar bloqueado nela; pg_blocking_pids prova que o segundo espera aquele primeiro, não outra suíte.
    let releaseBarrier!: () => void;
    const barrierReleased = new Promise<void>((resolve) => { releaseBarrier = resolve; });
    let barrierHeld!: (pid: number) => void;
    const held = new Promise<number>((resolve) => { barrierHeld = resolve; });
    const blocker = admin.$transaction(
      async (tx: any) => {
        const [{ pid }] = await tx.$queryRawUnsafe("SELECT pg_backend_pid()::int AS pid");
        await tx.$queryRawUnsafe("SELECT id FROM tenants WHERE id = $1::uuid FOR NO KEY UPDATE", w.tenantId);
        barrierHeld(pid);
        await barrierReleased;
      },
      { timeout: 60_000 },
    );
    const blockerPid = await held;
    const waitingBehind = async (pid: number): Promise<number> => {
      for (let i = 0; i < 10000; i += 1) {
        const rows = await admin.$queryRawUnsafe(
          `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
             AND query ILIKE '%FROM%tenants%FOR NO KEY UPDATE%' AND $1::int = ANY(pg_blocking_pids(pid))`, pid,
        ) as Array<{ pid: number }>;
        if (rows.length === 1) return rows[0]!.pid;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      throw new Error("troca não aguardou a trava da organização");
    };
    const results: Array<"ok" | string> = [];
    let replaceAB: Promise<number> | undefined;
    let replaceBA: Promise<number> | undefined;
    try {
      replaceAB = scopeStore
        .replace({ tenantId: w.tenantId, userId: a, actorUserId: b, actor: jwtFixtureActor(w.tenantId, b), scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] })
        .then(() => results.push("ok"), (error: any) => results.push(String(error?.reason ?? error?.message ?? error)));
      const firstPid = await waitingBehind(blockerPid);
      replaceBA = scopeStore
        .replace({ tenantId: w.tenantId, userId: b, actorUserId: a, actor: jwtFixtureActor(w.tenantId, a), scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] })
        .then(() => results.push("ok"), (error: any) => results.push(String(error?.reason ?? error?.message ?? error)));
      await waitingBehind(firstPid);
    } finally {
      releaseBarrier();
      await blocker;
    }
    await Promise.all([replaceAB, replaceBA]);
    assert.deepEqual(results, ["ok", "ok"], `as duas confirmam, sem 40P01: ${JSON.stringify(results)}`);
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

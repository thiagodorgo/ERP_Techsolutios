import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  waitForOwnBlockedOrSettled,
  withApplicationName,
  type SettledOutcome,
} from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-GRV-EXTRATO-AJUSTE-REENVIO (T-01 a T-04) — reenviar o ajuste do extrato não desconta nem paga o profissional duas
// vezes. Tudo pela ROTA HTTP, no PostgreSQL real, com o app inteiro rodando sob um papel efêmero NOSUPERUSER NOBYPASSRLS.
//
// O acesso é o de produção: token JWT, papel e permissões lidos do banco. As chaves de tela de Frota não vêm de papel nenhum
// (B-FROTA-SEG), então o arranjo as dá por CONCESSÃO NOMINAL (`user_permission_grants`), junto com as três do extrato. Nada
// depende da semente: o arquivo passa num banco só migrado, que é o do CI.
//
// A corrida (T-02) não usa relógio: o primeiro pedido fica parado DEPOIS do INSERT e ANTES do commit, por um portão no
// cliente Prisma do teste (nenhum gatilho, nenhum DDL na base compartilhada); o segundo só é solto quando o próprio
// Postgres mostra que ele espera o primeiro, ou quando ele já respondeu (o que acontece sem o índice).

const connectionString = process.env.DATABASE_URL;
const APPLICATION_NAME = buildApplicationName("extrato-ajuste-reenvio");

const GRANTED = [
  "professional_statements:read",
  "professional_statements:create",
  "professional_statements:update",
  "screen:fleet.statement",
  "screen:fleet.statementDetail",
] as const;

type Actor = { readonly tenantId: string; readonly userId: string; readonly token: string };
type Reply = { readonly status: number; readonly body: Record<string, any> };
type Org = { readonly tenantId: string; readonly author: Actor; readonly other: Actor };

if (!connectionString) {
  test("T-01 a T-04 (reenvio do ajuste do extrato) exigem DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let memStore: InMemoryCoreSaasStore | undefined;
  let baseUrl = "";
  let a: Org;
  let b: Org;

  // Pontos de parada do teste dentro do caminho de produção. Cada um vale para UMA passagem.
  let afterInsert: ((tx: any) => Promise<void>) | undefined;
  let beforeHolderRead: (() => Promise<void>) | undefined;

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  function override(target: any, overrides: Record<string, unknown>): any {
    return new Proxy(target, {
      get(inner, property) {
        if (typeof property === "string" && Object.hasOwn(overrides, property)) return overrides[property];
        const value = Reflect.get(inner, property);
        return typeof value === "function" ? value.bind(inner) : value;
      },
    });
  }

  function gatedClient(client: any): any {
    return override(client, {
      $transaction: (work: unknown, options: unknown) => {
        if (typeof work !== "function") return client.$transaction(work, options);
        return client.$transaction((tx: any) => {
          const entries = tx.professionalStatementEntry;
          return work(
            override(tx, {
              professionalStatementEntry: override(entries, {
                createManyAndReturn: async (args: unknown) => {
                  const created = await entries.createManyAndReturn(args);
                  const stop = afterInsert;
                  afterInsert = undefined;
                  if (stop) await stop(tx);
                  return created;
                },
                findMany: async (args: any) => {
                  const stop = args?.where?.client_action_id === undefined ? undefined : beforeHolderRead;
                  if (stop) {
                    beforeHolderRead = undefined;
                    await stop();
                  }
                  return entries.findMany(args);
                },
              }),
            }),
          );
        }, options);
      },
    });
  }

  async function call(actor: Actor, method: string, path: string, body?: Record<string, unknown>): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1/professional-statements${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${actor.token}`,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  const post = (actor: Actor, body: Record<string, unknown>) => call(actor, "POST", "", body);
  const adjustment = (profileId: string, clientActionId: string | undefined, changes: Record<string, unknown> = {}) => ({
    operator_profile_id: profileId,
    direction: "debit",
    description: "Adiantamento de dezembro",
    amount: 100,
    installment_total: 3,
    first_due_date: "2027-01-10",
    ...(clientActionId === undefined ? {} : { client_action_id: clientActionId }),
    ...changes,
  });

  /** O que ficou gravado para o profissional: lançamentos, parcelas, saldo (pela rota) e auditorias de criação. */
  async function recorded(org: Org, profileId: string) {
    const [row] = (await admin.$queryRawUnsafe(
      `SELECT count(DISTINCT group_id)::int AS groups, count(*)::int AS installments
         FROM professional_statement_entries WHERE tenant_id = $1::uuid AND operator_profile_id = $2::uuid AND deleted_at IS NULL`,
      org.tenantId,
      profileId,
    )) as Array<{ groups: number; installments: number }>;
    const ledger = await call(org.author, "GET", `?operator_profile_id=${profileId}&limit=100`);
    assert.equal(ledger.status, 200, JSON.stringify(ledger.body));
    return {
      groups: row!.groups,
      installments: row!.installments,
      balance: ledger.body.summary.currentBalance as number,
      audits: await audits(org, "professional_statement.created", profileId),
    };
  }

  async function audits(org: Org, action: string, profileId: string): Promise<number> {
    const [row] = (await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid AND action = $2 AND metadata->>'operatorProfileId' = $3`,
      org.tenantId,
      action,
      profileId,
    )) as Array<{ n: number }>;
    return row!.n;
  }

  async function seedUser(tenantId: string, name: string): Promise<string> {
    return one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
      tenantId,
      name,
      `extrato-${randomUUID()}@example.invalid`,
    );
  }

  /** Um profissional novo por caso: as contagens de um teste não enxergam as do outro. */
  async function professional(org: Org): Promise<string> {
    const userId = await seedUser(org.tenantId, "Profissional");
    return one(
      `INSERT INTO operator_profiles (tenant_id, user_id, full_name, updated_at) VALUES ($1::uuid, $2::uuid, 'Profissional', now()) RETURNING id`,
      org.tenantId,
      userId,
    );
  }

  async function seedOrg(label: string): Promise<Org> {
    const slug = `extrato-reenvio-${label}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['finance']) RETURNING id`, slug);
    // O portão de módulos lê a organização pelo serviço em memória injetado no app: o INSERT no banco, sozinho, não o satisfaz.
    memStore!.saveTenant({ id: tenantId, name: slug, status: "active", modules: ["finance"], createdAt: new Date() });
    // Papel da organização SEM permissão nenhuma: tudo o que o ator pode vem da concessão nominal dele.
    const roleId = await one(`INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'finance', 'Financeiro', 'tenant') RETURNING id`, tenantId);
    return { tenantId, author: await seedActor(tenantId, roleId, "Autor"), other: await seedActor(tenantId, roleId, "Outra pessoa") };
  }

  async function seedActor(tenantId: string, roleId: string, name: string): Promise<Actor> {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const userId = await seedUser(tenantId, name);
    await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
    // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId } });
    for (const key of GRANTED) {
      const permission = await ensurePermission(admin, key);
      await admin.$executeRawUnsafe(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 minute', now() + interval '1 day', 'Arranjo do teste do extrato', $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        permission.id,
      );
    }
    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: `extrato-${userId}@example.invalid`, roles: ["finance"] });
    return { tenantId, userId, token };
  }

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, withApplicationName(connectionString, APPLICATION_NAME));
    const [posture] = (await admin.$queryRawUnsafe(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      role.roleName,
    )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    await assertApplicationNamePropagated(role.client, APPLICATION_NAME);

    (globalThis as { prisma?: unknown }).prisma = gatedClient(role.client);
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
    memStore = new InMemoryCoreSaasStore();
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(memStore))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    a = await seedOrg("a");
    b = await seedOrg("b");
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    for (const org of [a, b]) {
      if (!org) continue;
      await admin.$transaction(
        async (tx: any) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx, org.tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    delete (globalThis as { prisma?: unknown }).prisma;
    await role?.drop();
    await admin?.$disconnect();
  });

  test("T-01 reenvio do mesmo ajuste devolve o grupo gravado", async () => {
    const profileId = await professional(a);
    const body = adjustment(profileId, randomUUID());
    const first = await post(a.author, body);
    const second = await post(a.author, body);
    assert.deepEqual(
      {
        statuses: [first.status, second.status],
        replayed: [first.body.replayed, second.body.replayed],
        sameGroup: second.body.data?.groupId === first.body.data?.groupId,
        ...(await recorded(a, profileId)),
      },
      { statuses: [201, 200], replayed: [undefined, true], sameGroup: true, groups: 1, installments: 3, balance: -100, audits: 1 },
    );
    assert.deepEqual(second.body.data, first.body.data, "o reenvio devolve exatamente o que o primeiro devolveu");
  });

  const status = (outcome: SettledOutcome<Reply>): number | string => (outcome.status === "fulfilled" ? outcome.value.status : "sem resposta");

  /** O 1º para depois do INSERT; o 2º entra; o 1º confirma ou desfaz. Devolve as respostas e o que o Postgres mostrou. */
  async function race(profileId: string, body: Record<string, unknown>, second: Record<string, unknown>, firstUndoes: boolean) {
    let entered!: (pid: number) => void;
    const inside = new Promise<number>((resolve) => (entered = resolve));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    afterInsert = async (tx) => {
      const [{ pid }] = (await tx.$queryRawUnsafe("SELECT pg_backend_pid()::int AS pid")) as Array<{ pid: number }>;
      entered(pid);
      await gate;
      if (firstUndoes) throw new Error("falha provocada pelo teste depois do INSERT");
    };
    const winner = captureSettled(post(a.author, body));
    // Se o 1º responder sem passar pelo INSERT, a corrida não existe: falha na hora com a resposta, em vez de esperar.
    const blockedBy = await Promise.race([
      inside,
      winner.then((outcome) => assert.fail(`o 1º envio não chegou ao INSERT: ${JSON.stringify(outcome)}`)),
    ]);
    const loser = captureSettled(post(a.author, second));
    let seen: string;
    try {
      seen = await waitForOwnBlockedOrSettled(admin, {
        applicationName: APPLICATION_NAME,
        blockedBy,
        loser,
        queryFragment: "professional_statement_entries",
        label: "o 2º envio do mesmo ajuste espera o 1º",
      });
    } finally {
      open();
    }
    return { statuses: [status(await winner), status(await loser)], waited: seen.startsWith("bloqueado: INSERT"), ...(await recorded(a, profileId)) };
  }

  test("T-02 dois envios ao mesmo tempo gravam um só, e se o primeiro desfaz o segundo grava", async () => {
    const confirmed = await professional(a);
    const same = adjustment(confirmed, randomUUID());
    const undone = await professional(a);
    const other = adjustment(undone, randomUUID());
    // Quantidades de parcela diferentes: a parcela 1 existe nos dois, então ainda colide; os dados não são os mesmos → 409.
    const uneven = await professional(a);
    const three = adjustment(uneven, randomUUID());
    assert.deepEqual(
      {
        primeiroConfirma: await race(confirmed, same, same, false),
        primeiroDesfaz: await race(undone, other, other, true),
        parcelasDiferentes: await race(uneven, three, { ...three, installment_total: 1 }, false),
      },
      {
        primeiroConfirma: { statuses: [201, 200], waited: true, groups: 1, installments: 3, balance: -100, audits: 1 },
        // A falha injetada depois do INSERT do 1º envio é um Error cru: sob o regime saneado de erros da main
        // (sendRouteError em src/modules/core-saas/routes/http.ts + classifyPublicError em
        // src/infra/logging/public-error.ts), Error que não é infra caída responde 400 — o 500 é reservado à
        // queda de infra. O rollback em si é afirmado por groups/installments/balance/audits e pelo 201 do 2º envio.
        primeiroDesfaz: { statuses: [400, 201], waited: true, groups: 1, installments: 3, balance: -100, audits: 1 },
        parcelasDiferentes: { statuses: [201, 409], waited: true, groups: 1, installments: 3, balance: -100, audits: 1 },
      },
    );
  });

  test("T-02b o dono da chave foi retirado no instante da repetição: nada é gravado e o mesmo pedido pode ser refeito", async () => {
    const profileId = await professional(a);
    const body = adjustment(profileId, randomUUID());
    const first = await post(a.author, body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    beforeHolderRead = async () => {
      const removed = await call(a.author, "DELETE", `/${first.body.data.groupId}`);
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
    };
    const second = await post(a.author, body);
    beforeHolderRead = undefined;
    assert.deepEqual([second.status, second.body.error?.reason], [409, "statement_retry"], JSON.stringify(second.body));
    assert.deepEqual(await recorded(a, profileId), { groups: 0, installments: 0, balance: 0, audits: 1 }, "nada foi gravado");
    assert.equal((await post(a.author, body)).status, 201, "refazer o mesmo pedido grava");
    assert.deepEqual(await recorded(a, profileId), { groups: 1, installments: 3, balance: -100, audits: 2 });
  });

  test("T-03 mesma chave com outro dado é recusada, campo a campo", async () => {
    const profileId = await professional(a);
    const otherProfileId = await professional(a);
    const body = adjustment(profileId, randomUUID());
    const first = await post(a.author, body);
    assert.equal(first.status, 201, JSON.stringify(first.body));

    const attempts: ReadonlyArray<readonly [string, Actor, Record<string, unknown>]> = [
      ["profissional", a.author, { operator_profile_id: otherProfileId }],
      ["natureza", a.author, { direction: "credit" }],
      ["valor", a.author, { amount: 200 }],
      ["valor, um centavo", a.author, { amount: 100.01 }],
      ["parcelas", a.author, { installment_total: 1 }],
      // 33,34 em 1 parcela é igual à 1ª das 3 parcelas de 100,00: só a QUANTIDADE denuncia que não é o mesmo pedido.
      ["parcelas, 1ª igual", a.author, { amount: 33.34, installment_total: 1 }],
      ["vencimento", a.author, { first_due_date: "2027-01-11" }],
      ["descrição", a.author, { description: "Outro motivo" }],
      ["outra pessoa", a.other, {}],
    ];
    const observed: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};
    for (const [label, actor, changes] of attempts) {
      const reply = await post(actor, { ...body, ...changes });
      observed[label] = [
        reply.status,
        reply.body.error?.reason,
        Object.keys(reply.body.error ?? {}).sort(),
        JSON.stringify(reply.body).includes(first.body.data.groupId),
      ];
      expected[label] = [409, "client_action_conflict", ["code", "message", "reason"], false];
    }
    assert.deepEqual(observed, expected);
    assert.deepEqual(await recorded(a, profileId), { groups: 1, installments: 3, balance: -100, audits: 1 });
    assert.deepEqual(await recorded(a, otherProfileId), { groups: 0, installments: 0, balance: 0, audits: 0 });
    assert.equal((await post(a.author, body)).status, 200, "o pedido original continua repetível");
  });

  test("T-04 alcance: organização, exclusão, sem chave e origem continuam como hoje", async () => {
    // Organização: a mesma chave é livre na outra; e uma não retira o lançamento da outra.
    const inA = await professional(a);
    const inB = await professional(b);
    const key = randomUUID();
    const fromA = await post(a.author, adjustment(inA, key));
    const fromB = await post(b.author, adjustment(inB, key));
    assert.deepEqual([fromA.status, fromB.status], [201, 201], JSON.stringify(fromB.body));
    assert.equal((await call(b.author, "DELETE", `/${fromA.body.data.groupId}`)).status, 404);
    // Profissional de outra organização é 404 antes da repetição, mesmo com chave já usada.
    assert.equal((await post(a.author, adjustment(inB, key))).status, 404);
    assert.deepEqual(await recorded(b, inB), { groups: 1, installments: 3, balance: -100, audits: 1 });

    // Exclusão: a 2ª é 404 e não audita de novo; a chave fica livre para lançar outra vez.
    const removals = [
      (await call(a.author, "DELETE", `/${fromA.body.data.groupId}`)).status,
      (await call(a.author, "DELETE", `/${fromA.body.data.groupId}`)).status,
    ];
    assert.deepEqual([removals, await audits(a, "professional_statement.removed", inA)], [[200, 404], 1]);
    const again = await post(a.author, adjustment(inA, key));
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.notEqual(again.body.data.groupId, fromA.body.data.groupId);
    assert.deepEqual(await recorded(a, inA), { groups: 1, installments: 3, balance: -100, audits: 2 });

    // Sem chave: cada envio é um lançamento, como sempre foi.
    const keyless = await professional(a);
    const sends = [(await post(a.author, adjustment(keyless, undefined))).status, (await post(a.author, adjustment(keyless, undefined))).status];
    assert.deepEqual(sends, [201, 201]);
    assert.deepEqual(await recorded(a, keyless), { groups: 2, installments: 6, balance: -200, audits: 2 });

    // Com origem (dano): repetir a mesma origem devolve o mesmo grupo, que nunca leva a chave do pedido.
    const damaged = await professional(a);
    const { createDefaultProfessionalStatementService } = await import("../src/modules/professional-statements/professional-statement.service.js");
    const service = await createDefaultProfessionalStatementService();
    const actor = { tenantId: a.tenantId, userId: a.author.userId, roles: [], permissions: [] };
    const launch = (sourceId: string) =>
      service.createForSource(actor, {
        operatorProfileId: damaged,
        entryType: "damage",
        direction: "debit",
        sourceType: "damage",
        sourceId,
        amount: 90,
        installmentTotal: 2,
        firstDueDate: new Date("2027-01-10T12:00:00.000Z"),
      });
    const damageId = randomUUID();
    const [firstLaunch, repeated] = [await launch(damageId), await launch(damageId)];
    assert.equal(repeated[0]!.groupId, firstLaunch[0]!.groupId);
    await launch(randomUUID());
    const [origin] = (await admin.$queryRawUnsafe(
      `SELECT count(DISTINCT group_id)::int AS groups, count(client_action_id)::int AS keyed FROM professional_statement_entries WHERE operator_profile_id = $1::uuid`,
      damaged,
    )) as Array<{ groups: number; keyed: number }>;
    assert.deepEqual(origin, { groups: 2, keyed: 0 });
  });
}

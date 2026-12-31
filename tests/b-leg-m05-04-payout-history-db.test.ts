import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { parseLegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { RlsPrismaLegacyPayoutHistoryRepository } from "../src/modules/legacy-archive/legacy-payout-history.repository.js";
import { LegacyPayoutHistoryService } from "../src/modules/legacy-archive/legacy-payout-history.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEG-M05-04a — a união das linhas antigas do repasse no PostgreSQL, sob papel sem bypass de RLS. Só dado sintético.

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(connectionString);
const SYSTEM = "patio_legacy";
const ORG_WIDE = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>() };
let role: EphemeralRole;

before(async () => {
  role = await createEphemeralRole(admin, connectionString, createPrismaClient);
});

after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

type LineOptions = {
  readonly transaction?: string | null; readonly yardId?: string; readonly vehicle?: string; readonly paidAt?: string; readonly recordClass?: string; readonly status?: string;
  readonly emission?: string;
  readonly money?: boolean;
};

async function seedOrganization() {
  const slug = `payout-history-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug } });
  const { id: userId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Financeiro", email: `${tenantId}@example.invalid` } });
  const branchId = await insertFilialSql(admin, tenantId);
  const { id: batchId } = await admin.legacyImportBatch.create({ data: {
    tenant_id: tenantId, source_snapshot: slug, extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "finance",
  } });
  const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", timezone: "America/Sao_Paulo" } })).id;
  const map = (source_table: string, source_key: string, target_model: string, target_id: string) => admin.legacyRecordMap.create({ data: {
    tenant_id: tenantId, source_system: SYSTEM, source_table, source_key, source_key_normalized: source_key, target_model, target_id, relation_type: "1:1", import_batch_id: batchId,
  } });
  const record = async (source_table: string, source_key: string, payload: Record<string, string | null>, record_class: string, branch?: string) => {
    const { id } = await admin.historicalRecord.create({ data: {
      tenant_id: tenantId, source_system: SYSTEM, source_table, source_key, record_class, period_state: "closed",
      branch_id: branch ?? null, payload, payload_schema_version: "legacy@1", import_batch_id: batchId,
    } });
    await map(source_table, source_key, "HistoricalRecord", id);
    return id;
  };
  /** Uma linha antiga como a carga a grava: colunas gerais num registro, as de dinheiro no outro, e o pátio ligado ao de dinheiro. */
  const line = async (ccId: string, person: string, balance: string, options: LineOptions = {}) => {
    const recordClass = options.recordClass ?? "historical";
    const id = await record("conta_corrente", ccId, {
      cc_id: ccId, cc_tipo_pessoa: person, cc_status_nome: options.status ?? "Quitado", cc_docto: options.vehicle ?? null,
      cc_idtransaction: options.transaction === undefined ? "tx-1" : options.transaction,
      cc_saldo: balance, cc_plataforma: "1.99", cc_empresa: "F1",
    }, recordClass, branchId);
    if (options.money === false) return id;
    const moneyId = await record("m04fin__conta_corrente", ccId, {
      cc_valor: "100.00", cc_impostos: "14.52", cc_municipio: "5.00", cc_emissao: options.emission ?? "2025-03-01", cc_vencto: "2025-03-05",
      cc_pagto: options.paidAt ?? "2025-03-04",
    }, recordClass);
    if (options.yardId) await admin.historicalLink.create({ data: {
      tenant_id: tenantId, historical_record_id: moneyId, target_entity_type: "Yard", target_entity_id: options.yardId, relation: "record_yard", match_confidence: "exact",
      import_batch_id: batchId,
    } });
    return id;
  };
  const pair = async (first: number, options: LineOptions = {}, balances: readonly [string, string] = ["62.38", "21.11"]) => {
    const ids = [await line(String(first), "Pátio", balances[0], options), await line(String(first + 1), "Gestor", balances[1], options)];
    return ids.sort()[0]!;
  };
  const grant = (scope: { scope_type: "ORGANIZATION" } | { scope_type: "YARD"; yard_id: string } | { scope_type: "BRANCH"; branch_id: string }) => admin.userAccessScope.create({ data: {
    tenant_id: tenantId, user_id: userId, created_by: userId, updated_by: userId, ...scope,
  } });
  return { tenantId, userId, batchId, actor: { tenantId, userId } as never, yard, map, line, pair, grant, branchId };
}

const service = () => new LegacyPayoutHistoryService(new RlsPrismaLegacyPayoutHistoryRepository(role.client), new RlsUserAccessScopeRepository(role.client));

test("T-13/T-15: a mesma transação antiga em duas organizações não se mistura, nem aparece na terceira, e a leitura não muda o banco", async () => {
  const [a, b, c] = [await seedOrganization(), await seedOrganization(), await seedOrganization()];
  for (const org of [a, b, c]) await org.grant({ scope_type: "ORGANIZATION" });
  const processId = randomUUID();
  await a.map("veiculos", "77", "ImpoundProcess", processId);
  const inA = await a.pair(901, { vehicle: "77" });
  const inB = await b.pair(901, {}, ["40.00", "30.00"]);
  const count = () => Promise.all([admin.historicalRecord.count({ where: { tenant_id: { in: [a.tenantId, b.tenantId] } } }), admin.legacyRecordMap.count({ where: { tenant_id: { in: [a.tenantId, b.tenantId] } } })]);
  const before = await count();

  const listA = await service().list(a.actor, { limit: 50 });
  assert.deepEqual([listA.total, listA.nextCursor, listA.groups.map(({ id }) => id)], [1, null, [inA]]);
  const [group] = listA.groups;
  assert.deepEqual([group!.processId, group!.date, group!.amountCents, group!.taxCents, group!.municipalTaxCents, group!.incomplete], [processId, "2025-03-04", 10_000, 1_452, 500, false]);
  assert.deepEqual(group!.parts.map(({ role: part, balanceCents }) => [part, balanceCents]), [["yard", 6_238], ["manager", 2_111]]);
  assert.deepEqual((await service().list(b.actor, { limit: 50 })).groups.map((item) => [item.id, item.processId, item.parts.map(({ balanceCents }) => balanceCents)]), [[inB, null, [4_000, 3_000]]]);
  assert.deepEqual(await service().list(c.actor, { limit: 50 }), { groups: [], total: 0, nextCursor: null });
  assert.deepEqual(await service().get(a.actor, inA), group);
  await assert.rejects(service().get(a.actor, inB), { statusCode: 404 });
  await assert.rejects(service().get(a.actor, randomUUID()), { statusCode: 404 });
  assert.deepEqual(await count(), before);
});

test("saldo de linha da carga M03 está em centavos: 6238 é R$ 62,38, nunca cem vezes mais", async () => {
  const org = await seedOrganization();
  await org.grant({ scope_type: "ORGANIZATION" });
  await admin.legacyImportBatch.update({ where: { id: org.batchId }, data: { checkpoint: { m03: { identity: "sintetica", byTable: { conta_corrente: {} } } } } });
  await org.pair(901, {}, ["6238", "21.11"]);
  const { groups } = await service().list(org.actor, { limit: 50 });
  // A segunda metade foi escrita em reais num lote que grava centavos: sai sem valor, não é adivinhada.
  assert.deepEqual(groups[0]!.parts.map(({ role: part, balanceCents }) => [part, balanceCents]), [["yard", 6_238], ["manager", null]]);
});

test("T-15: rota de erro nao muda banco — 400, 403 e 404 pela rota, com auditoria e fila de saída no retrato", async () => {
  const [{ default: express }, { createLegacyArchiveRouter }, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("express"), import("../src/modules/legacy-archive/index.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"), import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const [a, b] = [await seedOrganization(), await seedOrganization()];
  for (const org of [a, b]) await org.grant({ scope_type: "ORGANIZATION" });
  const inA = await a.pair(901);
  const inB = await b.pair(901);
  // Uma linha em cada trilha, para o retrato não comparar apenas conjuntos vazios.
  for (const org of [a, b]) {
    await admin.auditLog.create({ data: {
      tenant_id: org.tenantId, actor_user_id: org.userId, action: "payout.refund.requested", entity: "payout_charge", entity_id: randomUUID(), metadata: { amountCents: 100 },
    } });
    await admin.payoutOutboxEvent.create({ data: {
      tenant_id: org.tenantId, aggregate_type: "refund", aggregate_id: randomUUID(), event_type: "fixture", target: "stripe",
      idempotency_key: `fixture-${org.tenantId}`, payload: {}, occurred_at: new Date("2026-01-01T00:00:00Z"), next_attempt_at: new Date("2030-01-01T00:00:00Z"),
    } });
  }
  const snapshot = async () => {
    const where = { where: { tenant_id: { in: [a.tenantId, b.tenantId] } }, orderBy: { id: "asc" as const } };
    return {
      records: await admin.historicalRecord.findMany(where), maps: await admin.legacyRecordMap.findMany(where),
      links: await admin.historicalLink.findMany(where), audit: await admin.auditLog.findMany({ ...where, where: { ...where.where, action: { not: "permission.denied" } } }),
      payoutOutbox: await admin.payoutOutboxEvent.findMany(where), impoundOutbox: await admin.impoundOutboxEvent.findMany(where),
      billingOutbox: await admin.billingOutbox.findMany(where), entries: await admin.financialEntry.findMany(where),
    };
  };

  // A lista geral de Repasse exige também a chave da tela (RBAC_MATRIX.md, "Histórico de Repasse").
  let permissions: readonly Permission[] = ["screen:finance.payouts", "legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"];
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyArchiveRouter(undefined, undefined, async () => service(),
    async () => ({ source: "persistent_rbac", roles: ["finance"], permissions: [...permissions] })));
  const token = await signAccessToken({ user_id: a.userId, tenant_id: a.tenantId, email: `${a.tenantId}@example.invalid`, roles: ["finance"] });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const call = async (path: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/legacy-archive/payouts${path}`, { headers: { Authorization: `Bearer ${token}` } });
      return { status: response.status, text: await response.text() };
    };
    const before = await snapshot();
    assert.ok(before.audit.length >= 2 && before.payoutOutbox.length >= 2 && before.records.length > 0);
    assert.equal((await call(`/${inA}`)).status, 200, "a mesma rota lê o que é da organização");
    for (const path of ["?limit=0", "?cursor=x", `?tenant_id=${b.tenantId}`, "/nao-e-um-id", `/${inA}?tenantId=${b.tenantId}`]) {
      const { status, text } = await call(path);
      assert.equal(status, 400, `${path}: ${text}`);
    }
    for (const path of [`/${inB}`, `/${randomUUID()}`]) assert.equal((await call(path)).status, 404, path);
    permissions = ["screen:finance.payouts", "legacy_archive:read", "legacy_archive:read_yard"];
    for (const path of ["", `/${inA}`]) assert.equal((await call(path)).status, 403, path);
    assert.deepEqual(await snapshot(), before);
    // A única linha nova é a trilha da própria recusa: uma por 403, na organização de quem pediu. A trilha só vai ao banco
    // com CORE_SAAS_PERSISTENCE=prisma; no job em memória o banco não muda em nada.
    const denied = await admin.auditLog.findMany({ where: { tenant_id: { in: [a.tenantId, b.tenantId] }, action: "permission.denied" } });
    assert.deepEqual(denied.map((row) => [row.tenant_id, row.actor_user_id, row.entity]), Array(process.env.CORE_SAAS_PERSISTENCE === "prisma" ? 2 : 0).fill([a.tenantId, a.userId, "http_route"]));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-14: cada consulta do repositório só devolve a organização pedida, mesmo com o identificador da outra", async () => {
  const [a, b] = [await seedOrganization(), await seedOrganization()];
  await a.pair(901);
  const inB = await b.pair(901);
  // Conexão administradora de propósito: sem a política do banco, só o predicado da consulta separa as organizações.
  for (const client of [role.client, admin]) {
    const reader = new RlsPrismaLegacyPayoutHistoryRepository(client);
    const [own] = (await reader.listCandidates(a.tenantId, ORG_WIDE, {}, { limit: 1000 })).candidates;
    assert.equal((await reader.listCandidates(a.tenantId, ORG_WIDE, {}, { limit: 1000 })).candidates.length, 1);
    assert.equal(await reader.findCandidate(a.tenantId, inB), null);
    const parts = await reader.listPartsForGroups(a.tenantId, [own!.groupKey]);
    assert.equal(parts.length, 2);
    assert.ok(parts.every(({ recordId }) => recordId !== inB));
  }
});

test("T-16: quem é de um pátio não vê o outro na lista, no total, no detalhe nem pelo filtro", async () => {
  const org = await seedOrganization();
  const [mine, other] = [await org.yard("Pátio Norte"), await org.yard("Pátio Sul")];
  await org.grant({ scope_type: "YARD", yard_id: mine });
  const processId = randomUUID();
  await org.map("veiculos", "88", "ImpoundProcess", processId);
  const visible = await org.pair(901, { yardId: mine });
  const hidden = await org.pair(911, { yardId: other, transaction: "tx-2", vehicle: "88" });
  const unproved = await org.pair(921, { transaction: "tx-3" });
  // As duas linhas da mesma cobrança em pátios diferentes: nenhum dos dois é provado.
  await org.line("931", "Pátio", "62.38", { transaction: "tx-4", yardId: mine });
  await org.line("932", "Gestor", "21.11", { transaction: "tx-4", yardId: other });

  const list = await service().list(org.actor, { limit: 50 });
  assert.deepEqual([list.groups.map(({ id }) => id), list.total], [[visible], 1]);
  assert.equal((await service().list(org.actor, { limit: 50, processId })).total, 0);
  assert.equal((await service().get(org.actor, visible)).id, visible);
  for (const id of [hidden, unproved]) await assert.rejects(service().get(org.actor, id), { statusCode: 404 });
});

test("T-16b: alcance de filial e de pátio compara texto com texto, e três linhas sem data paginam em duas páginas", async () => {
  // Pagina 3 linhas SEM data em 2 páginas (limit 2). A página 2 nasce de um cursor cuja data é null:
  // só com o conserto do afterCursor a 3ª linha aparece (a cauda NULLS LAST continua por id).
  const pageIds = async (actor: never, expectedTotal: number) => {
    const seen: string[] = [];
    let cursor: { date: string | null; id: string } | undefined;
    for (let page = 0; page < 10; page += 1) {
      const { groups, total, nextCursor } = await service().list(actor, { limit: 2, cursor });
      assert.equal(total, expectedTotal, `página ${page + 1}: total`);
      assert.ok(groups.every(({ date }) => date === null), `página ${page + 1}: todas sem data`);
      seen.push(...groups.map(({ id }) => id));
      if (!nextCursor) break;
      const last = groups.at(-1)!;
      assert.equal(last.date, null, "o cursor que fecha a página é de uma linha sem data");
      cursor = { date: last.date, id: last.id };
    }
    return seen.sort();
  };

  // Filial (BRANCH): as três linhas vêm da carga com a filial; o recorte compara coluna TEXT com lista TEXT.
  const branchOrg = await seedOrganization();
  await branchOrg.grant({ scope_type: "BRANCH", branch_id: branchOrg.branchId });
  const branchNull = [
    await branchOrg.line("961", "Pátio", "0", { transaction: "tx-b-null-1", money: false }),
    await branchOrg.line("962", "Pátio", "0", { transaction: "tx-b-null-2", money: false }),
    await branchOrg.line("963", "Pátio", "0", { transaction: "tx-b-null-3", money: false }),
  ];
  assert.deepEqual(await pageIds(branchOrg.actor, branchNull.length), [...branchNull].sort());

  // Pátio (YARD): três linhas sem data no pátio do ator; a do pátio alheio não entra no total.
  const yardOrg = await seedOrganization();
  const [mine, other] = [await yardOrg.yard("Pátio Norte"), await yardOrg.yard("Pátio Sul")];
  await yardOrg.grant({ scope_type: "YARD", yard_id: mine });
  const yardNull = [
    await yardOrg.pair(901, { transaction: "tx-y-null-1", yardId: mine, paidAt: "0000-00-00", emission: "0000-00-00" }),
    await yardOrg.pair(911, { transaction: "tx-y-null-2", yardId: mine, paidAt: "0000-00-00", emission: "0000-00-00" }),
    await yardOrg.pair(921, { transaction: "tx-y-null-3", yardId: mine, paidAt: "0000-00-00", emission: "0000-00-00" }),
  ];
  await yardOrg.pair(931, { transaction: "tx-y-null-4", yardId: other, paidAt: "0000-00-00", emission: "0000-00-00" });
  assert.deepEqual(await pageIds(yardOrg.actor, yardNull.length), [...yardNull].sort());
});

test("T-NOTA1/NOTA3: uma linha do par sem pátio não herda o pátio da outra, e a filial vem da carga", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Único");
  // NOTA-1: mesmo cc_idtransaction, a linha do Pátio tem pátio e a da Gestora não.
  await org.line("941", "Pátio", "62.38", { transaction: "tx-nota1", yardId });
  await org.line("942", "Gestor", "21.11", { transaction: "tx-nota1" });
  const reader = new RlsPrismaLegacyPayoutHistoryRepository(role.client);
  const candidates = (await reader.listCandidates(org.tenantId, ORG_WIDE, {}, { limit: 1000 })).candidates;
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.yardId, null, "sem pátio em uma linha, o grupo não herda o pátio da outra");
  assert.equal(candidates[0]!.branchId, org.branchId, "a filial vem de cc_empresa, na linha de conta_corrente");
  const service = new LegacyPayoutHistoryService(reader, new RlsUserAccessScopeRepository(role.client));
  await org.grant({ scope_type: "YARD", yard_id: yardId });
  await assert.rejects(service.get(org.actor, candidates[0]!.id), { statusCode: 404 }, "quem é do pátio não abre grupo sem pátio provado");
});

test("T-17: linha de teste não entra em total nenhum e continua visível no arquivo geral, quando pedida", async () => {
  const org = await seedOrganization();
  await org.grant({ scope_type: "ORGANIZATION" });
  const real = await org.pair(901);
  const fake = await org.pair(911, { transaction: "tx-2", recordClass: "test" });
  // Uma linha de teste na mesma transação de uma real não completa nem altera o par.
  await org.line("921", "Pátio", "1.00", { recordClass: "test" });
  const list = await service().list(org.actor, { limit: 50 });
  assert.deepEqual([list.total, list.groups.map(({ id, parts, incomplete }) => [id, parts.length, incomplete])], [1, [[real, 2, false]]]);
  await assert.rejects(service().get(org.actor, fake), { statusCode: 404 });
  const archive = new PrismaLegacyArchiveReadRepository(role.client);
  const page = await archive.list(org.tenantId, parseLegacyArchiveListInput({ screen: "yard", source_table: "conta_corrente", record_class: "test" }), { organizationWide: true, branchIds: [] });
  assert.equal(page.total, 3);
});

test("T-05/T-12 no banco: ordem, página, período, situação e linha sem transação ou sem o registro de dinheiro", async () => {
  const org = await seedOrganization();
  await org.grant({ scope_type: "ORGANIZATION" });
  const newest = await org.pair(901, { paidAt: "2025-05-01" });
  const sameDay = [await org.pair(911, { transaction: "tx-2" }), await org.pair(921, { transaction: "tx-3", status: "Pendente" })].sort();
  const emptyDate = await org.pair(931, { transaction: "tx-4", paidAt: "0000-00-00" });
  // Sem transação, cada linha fica sozinha: juntar por valor ou data seria dedução.
  const loose = [await org.line("941", "Pátio", "62.38", { transaction: "", paidAt: "2025-01-02" }), await org.line("942", "Gestor", "21.11", { transaction: null, paidAt: "2025-01-02" })].sort();
  const bare = await org.line("951", "Pátio", "0", { transaction: "tx-5", money: false });
  const expected = [newest, ...sameDay, emptyDate, ...loose, bare];

  const seen: string[] = [];
  let cursor: { date: string | null; id: string } | undefined;
  for (let page = 0; page < 10; page += 1) {
    const { groups, total, nextCursor } = await service().list(org.actor, { limit: 2, cursor });
    assert.equal(total, expected.length);
    seen.push(...groups.map(({ id }) => id));
    if (!nextCursor) break;
    const last = groups.at(-1)!;
    cursor = { date: last.date, id: last.id };
  }
  assert.deepEqual(seen, expected);
  const ids = async (filter: { from?: string; to?: string; status?: string }) => (await service().list(org.actor, { limit: 50, ...filter })).groups.map(({ id }) => id);
  assert.deepEqual(await ids({ from: "2025-03-04", to: "2025-03-04" }), sameDay);
  assert.equal((await ids({ status: "PENDENTE" })).length, 1);
  assert.equal((await service().get(org.actor, emptyDate)).date, "2025-03-01", "sem data de quitação vale a de emissão gravada");
  const withoutMoney = await service().get(org.actor, bare);
  assert.deepEqual([withoutMoney.date, withoutMoney.incomplete, withoutMoney.amountCents, withoutMoney.parts[0]!.balanceCents], [null, true, null, 0]);
});

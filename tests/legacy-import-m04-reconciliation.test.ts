import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

import { legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import { reconcileM04Fields, reconcileM04Money, reconcileM04Report } from "../src/modules/legacy-import/reconciliation.engine.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { M04ReconciliationMoneyEffect } from "../src/modules/legacy-import/reconciliation.types.js";
import * as m04Import from "../src/modules/legacy-import/importers/m04.import.js";

const sourceSystem = "patio_legacy";
const patio = ["conta_corrente", "origem privada pátio 01"] as const;
const gestor = ["conta_corrente", "origem privada gestor 01"] as const;
const base: M04ReconciliationMoneyEffect = {
  origin: legacyM04RowOrigin("contas", "origem privada conta 01", sourceSystem),
  effect: "obligation",
  account: "conta privada",
  status: "open",
  currency: "BRL",
  month: "2026-12",
  process: "processo privado",
  yard: "pátio privado",
  branch: "filial privada",
  cents: "9007199254740993",
};

test("T-38: totais conta/período/status em centavos e um efeito por par", () => {
  const pair = { ...base, origin: { sourceSystem, members: [patio, gestor] as const }, cents: "7" };
  const settlement = { ...pair, effect: "settlement", status: "paid" } as const;
  const reversed = { ...pair, origin: { sourceSystem, members: [gestor, patio] as const } };
  const report = reconcileM04Money([base, pair, settlement], [settlement, reversed, base]);

  assert.equal(report.status, "ready");
  assert.equal(report.sourceEffects, 3);
  assert.equal(report.targetEffects, 3);
  assert.deepEqual(report.totals.map(({ sourceCents, targetCents, differenceCents }) =>
    [sourceCents, targetCents, differenceCents]).sort(), [["7", "7", "0"], ["9007199254741000", "9007199254741000", "0"]]);
  assert.equal(report.integritySha256, reconcileM04Money([settlement, pair, base], [base, pair, settlement]).integritySha256);
});

test("T-39: um centavo inexplicado ou compensado entre origens bloqueia", () => {
  const second = { ...base, origin: legacyM04RowOrigin("contas", "origem privada conta 02", sourceSystem), cents: "8" };
  const delta = reconcileM04Money([base], [{ ...base, cents: "9007199254740994" }]);

  assert.equal(delta.status, "blocked");
  assert.deepEqual(delta.blockers, ["M04_MONEY_UNEXPLAINED"]);
  assert.equal(delta.totals[0]?.differenceCents, "1");

  const offsets = reconcileM04Money([base, second], [{ ...base, cents: "9007199254740994" }, { ...second, cents: "7" }]);
  assert.equal(offsets.totals[0]?.differenceCents, "0");
  assert.equal(offsets.status, "blocked");
  assert.equal(offsets.differences, 2);
  assert.equal(reconcileM04Money([base], []).status, "blocked");
  assert.equal(reconcileM04Money([], []).status, "blocked");
});

test("T-39: duas representações do mesmo membro não podem certificar paridade", () => {
  const pair = { ...base, origin: { sourceSystem, members: [patio, gestor] as const } };
  const half = { ...base, origin: legacyM04RowOrigin(...patio, sourceSystem) };
  assert.throws(() => reconcileM04Money([pair], [pair, half]), /m04_money_duplicate_origin/);
});

test("T-40: o agregado não publica referências operacionais, origem ou conta brutas", () => {
  const report = reconcileM04Money([base], [{ ...base, cents: "1" }]);
  assert.equal(JSON.stringify(report).includes("privad"), false);
  assert.match(report.integritySha256, /^[0-9a-f]{64}$/);
});

test("T-65: paridade de centavos não cobre vínculo de conta, processo, pátio ou filial perdido", () => {
  for (const [field, different] of [
    ["account", "outra conta"], ["process", undefined], ["yard", undefined], ["branch", undefined],
    ["month", "2026-11"], ["status", "paid"],
  ] as const) {
    const report = reconcileM04Money([base], [{ ...base, [field]: different }]);
    assert.equal(report.status, "blocked", field);
    assert.equal(report.differences, 1, field);
  }
});


function m04CensusFixture() {
  const csv = (url: URL) => readFileSync(url, "utf8").trimEnd().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"));
  const inventory = csv(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url))
    .map(([itemId, , origin, description, , usage]) =>
      ({ itemId: itemId!, origin: origin!, description: description!, usage: usage! }));
  const entries = csv(new URL("../docs/migracao-legado/entradas-saidas-m04.csv", import.meta.url))
    .map(([id, , , description]) => ({ id: id!, description: description! }));
  const ids = [...inventory.map(({ itemId }) => itemId), ...entries.map(({ id }) => id)];
  const source = ids.map((itemId) => ({
    itemId,
    observations: [{ sourceSystem, sourceKey: "chave privada", value: "valor privado", destination: "destino privado" }],
  }));
  return { inventory, entries, ids, source };
}

test("dinheiro M04: por grupo, importado mais histórico e espera fecha com o extrator", () => {
  const { inventory, entries, source } = m04CensusFixture();
  const rows = { contas: [
    { sourceKey: "importado", row: { ct_valor: "31,28" } },
    { sourceKey: "historico", row: { ct_valor: "20,11" } },
    { sourceKey: "espera", row: { ct_valor: "15,09" } },
  ], veiculos_custo: [{ sourceKey: "custo", row: { vc_valor: "40,23" } }] };
  const prepared = { units: [
    [{ origin: { table: "contas", sourceKey: "importado" }, money: { kind: "ready" } }],
    [{ origin: { table: "contas", sourceKey: "historico" }, money: { kind: "history" } }],
    [{ origin: { table: "contas", sourceKey: "espera" }, money: { kind: "hold", motive: "status_desconhecido" } }],
    [{ origin: { table: "veiculos_custo", sourceKey: "custo" }, money: { kind: "hold", motive: "status_desconhecido" } }],
  ] } as m04Import.M04ArchivePlan;
  const archive = Object.entries(rows).flatMap(([table, entries]) => entries.map(({ sourceKey, row }) => ({
    table, sourceKey, payload: row,
    retentionReasons: ["espera", "custo"].includes(sourceKey) ? ["status_desconhecido"] : [],
  })));
  const report = (imported: string, evidence = archive) => m04Import.reconcileM04MoneyAllocation(
    { inventory, rows, sourceSystem, prepared } as m04Import.M04ArchiveProjectionInput,
    evidence, { source: [], target: [{ ...base, origin: legacyM04RowOrigin("contas", "importado", sourceSystem), cents: imported }] },
  );
  const actual = report("3128");
  assert.deepEqual(actual, { unexplained: 0, totals: [
    { group: '["contas","ct_valor"]', importedCents: "3128", historicalCents: "2011",
      heldCents: "1509", sourceCents: "6648", differenceCents: "0" },
    { group: '["veiculos_custo","vc_valor"]', importedCents: "0", historicalCents: "0",
      heldCents: "4023", sourceCents: "4023", differenceCents: "0" },
  ] });
  assert.equal(report("3129").totals[0]?.differenceCents, "1");
  const missingWait = report("3128", archive.filter(({ sourceKey }) => sourceKey !== "espera"));
  assert.equal(missingWait.totals[0]?.differenceCents, "-1509");
  assert.equal(missingWait.unexplained, 1);
  const closedWait = report("3128", archive.map((row) =>
    row.sourceKey === "espera" ? { ...row, openRetentionReasons: [] } : row));
  assert.equal(closedWait.totals[0]?.heldCents, "0");
  assert.equal(closedWait.totals[0]?.differenceCents, "-1509");

  const snapshot = { inventory, entries, source, target: source, money: { source: [base], target: [base] } };
  assert.equal(reconcileM04Report({ ...snapshot, allocation: actual }).status, "ready");
  const mismatch = reconcileM04Report({ ...snapshot, allocation: closedWait });
  assert.equal(mismatch.money.status, "blocked");
  assert.ok(mismatch.money.blockers.includes("M04_MONEY_ALLOCATION_UNEXPLAINED"));
  assert.equal(mismatch.status, "blocked");
});

test("a evidência do lote confronta o extrator com o acervo e mantém a retenção bloqueante", () => {
  const { inventory, entries } = m04CensusFixture();
  const rows = { atendimento_seguradora: [{ sourceKey: "chave privada", row: { at_valor_cliente: "10,00" } }] };
  const target = [{
    table: "atendimento_seguradora", sourceKey: "chave privada",
    payload: { at_valor_cliente: "11,00" }, retentionReasons: ["par_incompleto"],
  }];
  const snapshot = m04Import.produceM04BatchEvidence({ inventory, entries, sourceSystem, rows }, target);
  const report = reconcileM04Report(snapshot);

  assert.equal(report.status, "blocked");
  assert.deepEqual(report.census.retentions, [{ reason: "par_incompleto", count: 1 }]);
  assert.equal(report.census.fields.find(({ itemId }) => itemId === "atendimento_seguradora.at_valor_cliente")?.differences, 1);
  assert.equal(report.census.entries.find(({ itemId }) => itemId === "E-085")?.missingEvidence, true);
  assert.doesNotMatch(JSON.stringify(report), /chave privada|10,00|11,00/);
});

test("T-37: duas operações na mesma tabela continuam sem evidência mesmo com o cadastro conferido", () => {
  const { inventory, entries } = m04CensusFixture();
  const row = { bc_id: "002", bc_cod_func: "Banco sintético" };
  const evidence = m04Import.produceM04BatchEvidence({
    inventory, entries, sourceSystem, rows: { bancos: [{ sourceKey: "002", row }] },
  }, [{ table: "bancos", sourceKey: "002", payload: row, retentionReasons: [] }]);
  const report = reconcileM04Report(evidence);

  assert.equal(report.status, "blocked");
  const field = report.census.fields.find(({ itemId }) => itemId === "bancos.bc_cod_func");
  assert.ok(field);
  assert.equal(field.missingEvidence, false);
  assert.equal(field.differences, 0);
  assert.deepEqual(report.census.entries.map(({ itemId, missingEvidence }) => [itemId, missingEvidence]),
    entries.map(({ id }) => [id, true]));
  const sameTable = report.census.entries.filter(({ itemId }) => itemId === "E-014" || itemId === "E-071");
  assert.equal(sameTable.length, 2);
  assert.ok(sameTable.every(({ missingEvidence }) => missingEvidence));
});

test("uma retenção persistida bloqueia a conferência mesmo quando todos os valores coincidem", async () => {
  const { inventory, entries, source } = m04CensusFixture();
  const repository = new InMemoryLegacyReconciliationRepository();
  const access = { listByUserForTenant: async (userId: string) => [{ scope_type: userId === "recortado" ? "YARD" : "ORGANIZATION", yard_id: "pátio" }] };
  const service = new LegacyReconciliationService(repository, access);
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const batchId = "00000000-0000-4000-8000-000000000002";
  const retentions = [{ reason: "par_incompleto", count: 1 }];
  const report = await service.generateM04(tenantId, null, batchId, {
    inventory, entries, source, target: source, money: { source: [base], target: [base] }, retentions,
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.money.status, "ready");
  assert.ok([...report.census.fields, ...report.census.entries].every(({ differences, missingEvidence }) => !missingEvidence && differences === 0));

  const actor: AuthenticatedActor = {
    userId: "organização", tenantId, roles: ["finance"], permissions: ["legacy_import:read", "legacy_import:read_reconciliation"],
    explicitPermissions: true,
  };
  const read = await service.get(actor, batchId, report.version);
  assert.equal(read.status, "blocked");
  assert.deepEqual(read.dimensions, {});
  assert.deepEqual("retentions" in read ? read.retentions : undefined, retentions);
  await assert.rejects(service.get({ ...actor, userId: "recortado" }, batchId, report.version), { statusCode: 404 });
});

test("o produtor distingue estrutura vazia comprovada, preenchimento indevido e revisão ausente", () => {
  const { inventory, entries } = m04CensusFixture();
  const input = {
    inventory, entries, sourceSystem,
    rows: { bancos: [
      { sourceKey: "vazio", row: { bc_saldo: "" } },
      { sourceKey: "preenchido", row: { bc_saldo: "10" } },
      { sourceKey: "sem-revisao", row: { bc_saldo: null } },
    ] },
  };
  const target = [
    { table: "bancos", sourceKey: "vazio", payload: {}, retentionReasons: [] },
    { table: "bancos", sourceKey: "preenchido", payload: {}, retentionReasons: ["campo_estrutural_preenchido"] },
  ];
  const report = reconcileM04Report(m04Import.produceM04BatchEvidence(input, target));
  const field = report.census.fields.find(({ itemId }) => itemId === "bancos.bc_saldo");
  assert.deepEqual([field?.sourceCount, field?.targetCount, field?.differences, field?.missingEvidence], [3, 2, 2, false]);
  assert.equal(report.status, "blocked");
});

test("o produtor compara os cinco campos do razão sem usar a cópia do acervo como destino", () => {
  const { inventory, entries } = m04CensusFixture();
  const row = { ct_valor: "12,50", ct_emissao: "2022-01-03", ct_vencto: "2022-02-05", ct_pagto: "2022-02-06", ct_valorpago: "8,25" };
  const archive = [{ table: "contas", sourceKey: "conta-ficticia", payload: row, retentionReasons: [] }];
  const evidence = [{
    sourceKey: "conta-ficticia",
    title: { amountCents: "1250", issuedOn: "2022-01-03", dueOn: "2022-02-05" },
    settlement: { amountCents: "824", paidOn: "2022-02-06" },
  }];
  const snapshot = m04Import.produceM04BatchEvidence(
    { inventory, entries, sourceSystem, rows: { contas: [{ sourceKey: "conta-ficticia", row }] } },
    archive, { source: [], target: [] }, evidence,
  );
  const report = reconcileM04Fields(snapshot);
  assert.deepEqual(report.fields.filter(({ itemId }) => Object.hasOwn(row, itemId.split(".")[1]!))
    .map(({ itemId, differences }) => [itemId, differences]), [
    ["contas.ct_emissao", 0], ["contas.ct_vencto", 0], ["contas.ct_valor", 0], ["contas.ct_pagto", 0], ["contas.ct_valorpago", 1],
  ]);
});

test("T-36/T-37: a conferência M04 inclui os 214 itens nominais na ordem do inventário", () => {
  const { inventory, entries, ids, source } = m04CensusFixture();
  const input = { inventory, entries, source, target: [...source].reverse() };
  const report = reconcileM04Fields(input);

  assert.equal(report.status, "ready");
  assert.deepEqual(report.fields.map(({ itemId }) => itemId), ids.slice(0, 191));
  assert.deepEqual(report.entries.map(({ itemId }) => itemId), ids.slice(191));
  assert.equal(report.fields[0]?.destination, "LegacyRecordMap");
  assert.equal(report.entries[0]?.destination, entries[0]?.description);
  assert.ok([...report.fields, ...report.entries].every(({ differences }) => differences === 0));
  assert.equal(JSON.stringify(report).includes("privad"), false);
  assert.match(report.integritySha256, /^[a-f0-9]{64}$/);
  assert.equal(report.integritySha256, reconcileM04Fields(input).integritySha256);
});

test("T-36/T-37: troca de valores, destino ou evidência ausente bloqueiam mesmo sem delta de contagem", () => {
  const { inventory, entries, ids, source } = m04CensusFixture();
  const target = structuredClone(source);
  target[0]!.observations[0]!.value = "divergência privada";
  target[191]!.observations[0]!.destination = "outro destino privado";
  target[2]!.observations[0]!.sourceSystem = "outro sistema privado";
  target.splice(1, 1);
  const report = reconcileM04Fields({ inventory, entries, source, target });

  assert.equal(report.status, "blocked");
  assert.equal(report.fields[0]?.countDifference, 0);
  assert.equal(report.fields[0]?.differences, 1);
  assert.equal(report.fields[1]?.itemId, ids[1]);
  assert.equal(report.fields[1]?.missingEvidence, true);
  assert.equal(report.fields[2]?.differences, 2);
  assert.equal(report.entries[0]?.countDifference, 0);
  assert.equal(report.entries[0]?.differences, 1);
  assert.equal(JSON.stringify(report).includes("privad"), false);
  assert.throws(() => reconcileM04Fields({
    inventory, entries, source, target: [...source, source[0]],
  }), /m04_census_duplicate_item/);
});

test("T-36/T-37: evidência vazia declarada é distinta de item omitido, e duplicata é recusada", () => {
  const { inventory, entries, source } = m04CensusFixture();
  const sides = source.map((item, index) => index === 0 ? { ...item, observations: [] } : item);
  const input = { inventory, entries, source: sides, target: sides };
  const report = reconcileM04Fields(input);

  assert.equal(report.status, "ready");
  assert.equal(report.fields[0]?.sourceCount, 0);
  assert.equal(report.fields[0]?.missingEvidence, false);
  const omitted = reconcileM04Fields({ ...input, source: sides.slice(1), target: sides.slice(1) });
  assert.equal(omitted.status, "blocked");
  assert.equal(omitted.fields[0]?.missingEvidence, true);
  const duplicate = source.map((item, index) => index === 0
    ? { ...item, observations: [...item.observations, ...item.observations] }
    : item);
  assert.throws(() => reconcileM04Fields({ ...input, target: duplicate }),
    /m04_census_duplicate_origin/);
  assert.throws(() => reconcileM04Fields({
    ...input, target: [...sides, { itemId: "item-incorreto", observations: [] }],
  }), /m04_census_unknown_item/);
});

test("T-36/T-37/T-39: a conferência conjunta bloqueia só com diferença de campo ou de centavo", () => {
  const { inventory, entries, source } = m04CensusFixture();
  const input = { inventory, entries, source, target: source, money: { source: [base], target: [base] } };
  const ready = reconcileM04Report(input);
  assert.equal(ready.status, "ready");

  const unbalanced = reconcileM04Report({
    ...input, money: { source: [base], target: [{ ...base, cents: "9007199254740994" }] },
  });
  assert.equal(unbalanced.status, "blocked");
  assert.equal(unbalanced.census.status, "ready");
  assert.equal(unbalanced.money.totals[0]?.differenceCents, "1");

  const missingField = reconcileM04Report({ ...input, target: source.slice(1) });
  assert.equal(missingField.status, "blocked");
  assert.equal(missingField.money.status, "ready");
  assert.equal(missingField.census.fields[0]?.missingEvidence, true);
  assert.notEqual(ready.integritySha256, missingField.integritySha256);
});

test("T-40/T-47: a reconciliação M04 persiste só agregados e repete sem duplicar resultados", async () => {
  const { inventory, entries, source } = m04CensusFixture();
  const input = { inventory, entries, source, target: source, money: { source: [base], target: [base] } };
  const repository = new InMemoryLegacyReconciliationRepository();
  const service = new LegacyReconciliationService(repository, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const batchId = "00000000-0000-4000-8000-000000000002";
  const blockedBatchId = "00000000-0000-4000-8000-000000000003";

  const ready = await service.generateM04(tenantId, null, batchId, input);
  const rows = await repository.list(tenantId, batchId);
  assert.equal(ready.status, "ready");
  assert.deepEqual(rows.map(({ dimension }) => dimension), ["money", "parity"]);
  assert.ok(rows.every((row) => row.report_version === ready.version && row.integrity_sha256 === ready.integritySha256));
  assert.deepEqual(rows[0]?.result, { data: ready.money, blockers: [] });
  assert.deepEqual(rows[1]?.result, { data: ready.census, blockers: [] });
  assert.doesNotMatch(JSON.stringify(rows.map(({ result }) => result)), /privad/);
  const permissions = ["legacy_import:read", "legacy_import:read_reconciliation"] as const;
  const actor: AuthenticatedActor = {
    tenantId, userId: "00000000-0000-4000-8000-000000000004", roles: ["finance"],
    permissions: [...permissions, "legacy_archive:read_financial"], explicitPermissions: true,
  };
  const read = await service.get(actor, batchId, ready.version);
  assert.deepEqual(read.dimensions, { money: rows[0]?.result, parity: rows[1]?.result });
  const redacted = await service.get({ ...actor, permissions }, batchId, ready.version);
  assert.deepEqual(redacted.dimensions, {});
  await service.generateM04(tenantId, null, batchId, input);
  assert.deepEqual(await repository.list(tenantId, batchId), rows);

  const divergent = { ...input, money: { source: [base], target: [{ ...base, cents: "9007199254740994" }] } };
  await assert.rejects(service.generateM04(tenantId, null, batchId, divergent), /reconciliation_integrity_mismatch/);
  assert.deepEqual(await repository.list(tenantId, batchId), rows);
  const blocked = await service.generateM04(tenantId, null, blockedBatchId, divergent);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.money.totals[0]?.differenceCents, "1");
  assert.deepEqual((await repository.list(tenantId, blockedBatchId)).map(({ status }) => status), ["blocked", "blocked"]);
});

test("G2: lote incompleto sem origens não herda esperas da organização", async () => {
  const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
  const { inventory, entries } = m04CensusFixture();
  const checkpoint = { m04: { identity: "fixture", applied: 0, replayed: 0, retained: 0, nextUnitIndex: 0 } };
  const batch = {
    id: "lote", state: "failed", checkpoint, source_snapshot: "fixture",
    extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "finance",
  };
  const saved: { dimension: string; result: { data: { retentions: unknown } } }[] = [];
  const tx = {
    $executeRaw: async () => 1, $queryRaw: async () => [{ locked: 1 }],
    legacyImportBatch: { findFirst: async () => batch, update: async () => batch },
    legacyImportIssue: { groupBy: async () => [{ reason: "m04_status_desconhecido", _count: { _all: 3 } }] },
    legacyReconciliationResult: {
      findFirst: async () => null,
      upsert: async ({ create }: { create: typeof saved[number] }) => saved.push(create),
    },
  };
  const client = { $transaction: async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx) };
  const repository = new PrismaLegacyImportRepository(client as unknown as import("@prisma/client").PrismaClient);
  const args = {
    sourceSnapshot: "fixture", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1",
    scope: "finance", state: "failed", checkpoint, counters: {},
    m04Reconciliation: { inventory, entries, sourceSystem, rows: {}, prepared: { units: [] } },
  };
  await repository.finishBatchAndReleaseLease("org", batch.id, args as unknown as
    Parameters<typeof repository.finishBatchAndReleaseLease>[2], { batchId: batch.id, ownerToken: "fixture", generation: 1n });
  const parity = saved.find(({ dimension }) => dimension === "parity");
  assert.ok(parity);
  assert.equal(Object.hasOwn(parity.result.data, "retentions"), false);
});
// B-LEG-M13-05 fatia e — T-MO-03 (sete pares) e T-MO-11 (dado pessoal, fiscal, links e isolamento
// da projeção). Casos das mutações M-MO-03 (item ambíguo), M-MO-11 (CPF sem gate) e M-MO-12 (vínculo
// de processo do CT-e). Produto exercitado: projectMonthlyAuthorityBatch / resolveMonthlyAuthorityGroupLabels.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { Prisma, PrismaClient } from "@prisma/client";

import { PrismaLegacyArchiveRepository } from "../src/modules/legacy-archive/legacy-archive.repository.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { composeM03Archive, type M03ArchiveSource } from "../src/modules/legacy-import/importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../src/modules/legacy-import/importers/m03.js";

import {
  MONTHLY_PROJECTION_PERSONAL_PURPOSE,
  projectMonthlyAuthorityBatch,
  readMonthlyAuthorityProjection,
  resolveMonthlyAuthorityGroupLabels,
  type MonthlyProjectionArchiveCteRow,
  type MonthlyProjectionArchiveFacts,
  type MonthlyProjectionArchiveItemRow,
  type MonthlyProjectionCardKey,
  type MonthlyProjectionChargeRow,
  type MonthlyProjectionCommentRow,
  type MonthlyProjectionContext,
  type MonthlyProjectionFacts,
  type MonthlyProjectionFiscalRow,
  type MonthlyProjectionManualRow,
  type MonthlyProjectionOutcome,
  type MonthlyProjectionRoleRow,
  type MonthlyPairClassification,
} from "../src/modules/reports/monthly-authority.projection.js";
import { projectMonthlyAuthorityRow } from "../src/modules/reports/monthly-authority.types.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const YARDS = ["yard-a", "yard-b"] as const;
const ZONE = "America/Sao_Paulo";

function context(overrides: Partial<MonthlyProjectionContext> = {}): MonthlyProjectionContext {
  return {
    tenantId: ORG,
    surface: "console",
    gates: { personal: true, fiscal: true },
    allowedYardIds: [...YARDS],
    ...overrides,
  };
}

function facts(overrides: Partial<MonthlyProjectionFacts> = {}): MonthlyProjectionFacts {
  return {
    processFacts: new Map(),
    roles: [],
    charges: [],
    comments: [],
    fiscalDocuments: [],
    manualDocuments: [],
    archive: new Map(),
    archiveItems: [],
    archiveCte: [],
    ...overrides,
  };
}

function card(overrides: Partial<MonthlyProjectionCardKey> = {}): MonthlyProjectionCardKey {
  return { rowId: "p1", processId: "p1", ...overrides };
}

function project(
  f: MonthlyProjectionFacts,
  ctx: MonthlyProjectionContext = context(),
  cards: readonly MonthlyProjectionCardKey[] = [card()],
): Map<string, MonthlyProjectionOutcome> {
  return projectMonthlyAuthorityBatch(cards, f, ctx);
}

function one(f: MonthlyProjectionFacts, ctx: MonthlyProjectionContext = context()): MonthlyProjectionOutcome {
  const out = project(f, ctx).get("p1");
  assert.ok(out, "a linha p1 tem projeção");
  return out;
}

let chargeSeq = 0;
function charge(overrides: Partial<MonthlyProjectionChargeRow> = {}): MonthlyProjectionChargeRow {
  chargeSeq += 1;
  return {
    processId: "p1", id: `chg-${chargeSeq}`, kind: "REMOVAL", quantity: "1.00", totalAmount: "10.00",
    serviceCatalogId: null, adjustmentOfChargeId: null, ...overrides,
  };
}

function role(overrides: Partial<MonthlyProjectionRoleRow> = {}): MonthlyProjectionRoleRow {
  return {
    processId: "p1", id: `role-${overrides.role ?? "X"}-${Math.random()}`, partyId: "party-1", role: "OWNER",
    displayName: "Maria Silva", documentType: "CPF", documentKey: "12345678901", documents: [],
    effectiveAt: new Date("2026-11-01T00:00:00Z"), endedAt: null, ...overrides,
  };
}

function comment(overrides: Partial<MonthlyProjectionCommentRow> = {}): MonthlyProjectionCommentRow {
  return { processId: "p1", id: "cmt-1", chargeId: "chg-1", body: "texto", ...overrides };
}

function fd(overrides: Partial<MonthlyProjectionFiscalRow> = {}): MonthlyProjectionFiscalRow {
  return {
    processId: "p1", yardId: "yard-a", documentType: "NFSE", status: "CONFIRMED",
    number: "1001", accessKey: null, issuedAt: new Date("2026-11-05T13:00:00Z"), cancelled: false, ...overrides,
  };
}

function fm(overrides: Partial<MonthlyProjectionManualRow> = {}): MonthlyProjectionManualRow {
  return {
    processId: "p1", yardId: "yard-a", documentType: "NFSE", status: "REGISTERED", documentNumber: "2002",
    accessKey: null, issueDate: "2026-11-05", documentUrl: null, notes: null, voided: false, ...overrides,
  };
}

function archive(overrides: Partial<MonthlyProjectionArchiveFacts> = {}): MonthlyProjectionArchiveFacts {
  return {
    tenantId: ORG, sourceSystem: LEGACY_ARCHIVE_SOURCE_SYSTEM, sourceKey: "ve-1",
    confirmed: true, ownerName: null, driverName: null, companyKey: "6", yardKey: "3",
    fiscalKey: null, fiscalNumber: null, fiscalIssueDate: null, fiscalNotes: null,
    links: [null, null, null, null], ...overrides,
  };
}

function item(overrides: Partial<MonthlyProjectionArchiveItemRow> = {}): MonthlyProjectionArchiveItemRow {
  return {
    tenantId: ORG, sourceSystem: LEGACY_ARCHIVE_SOURCE_SYSTEM,
    cardKey: "ve-1", id: "item-1", companyKey: "6", itemCode: "22", quantity: "2", amountOrigin: "archive", amount: "15.00",
    notes: null, deleted: false, ...overrides,
  };
}

function cte(overrides: Partial<MonthlyProjectionArchiveCteRow> = {}): MonthlyProjectionArchiveCteRow {
  return {
    tenantId: ORG, sourceSystem: LEGACY_ARCHIVE_SOURCE_SYSTEM,
    cardKey: "ve-1", id: "df-1", number: "9001", companyKey: "6", yardKey: "3",
    typeCode: "CT-e", confirmed: true, deleted: false, ...overrides,
  };
}

const classification = (entries: MonthlyPairClassification["liveCatalog"], extra: Partial<MonthlyPairClassification> = {}): MonthlyPairClassification => ({
  organizationId: ORG, liveCatalog: entries, ...extra,
});

const archiveCard: MonthlyProjectionCardKey = {
  rowId: "rec-1", archiveRecordId: "rec-1", archiveSourceKey: "ve-1", archiveSourceSystem: LEGACY_ARCHIVE_SOURCE_SYSTEM,
};

// ─────────────────────────────────────────────────────────────────────────────
// T-MO-03 · sete pares
// ─────────────────────────────────────────────────────────────────────────────

test("T-MO-03 · L1/L2 nativos por REMOVAL/DAILY com fonte congelada; L3–L7 vazios; 14 lugares presentes", () => {
  const out = one(facts({
    charges: [
      charge({ kind: "REMOVAL", quantity: "1.00", totalAmount: "250.00" }),
      charge({ kind: "DAILY", quantity: "1.00", totalAmount: "30.00" }),
      charge({ kind: "DAILY", quantity: "1.00", totalAmount: "30.00" }),
    ],
  }));
  const { cells } = out;
  assert.equal(cells.l1Quantity, "1");
  assert.equal(cells.l1Amount, 25000n);
  assert.equal(cells.l2Quantity, "2");
  assert.equal(cells.l2Amount, 6000n);
  for (const group of ["l3", "l4", "l5", "l6", "l7"] as const) {
    assert.equal(cells[`${group}Quantity`], null, `${group} sem classificação publicada`);
    assert.equal(cells[`${group}Amount`], null);
  }
  // Os 14 lugares dos pares + pessoas + obs + fiscal existem sempre (posições preservadas no contrato de a).
  for (const key of ["l1Quantity", "l1Amount", "l7Quantity", "l7Amount", "notes", "fiscalLink4"] as const) {
    assert.ok(Object.hasOwn(cells, key), `célula ${key} presente`);
  }
  assert.equal(Object.keys(cells).length, 28);
  // Integração com o formatador de a: decimal exato com vírgula e BRL em centavos.
  const row = projectMonthlyAuthorityRow({ ...cells }, ZONE);
  assert.equal(row.l1Amount, "250,00");
  assert.equal(row.l2Quantity, "2");
});

// Coluna historical = vei_valtotal na unidade da fonte (reais em texto); centavos esperados.
const hybridCases = [
  ["só vivo", "100.00", null, "1", 10000n, false],
  ["só histórico", null, "100.00", "1", 10000n, false],
  ["iguais", "100.00", "100.00", "1", 10000n, false],
  ["diferentes", "100.00", "250.00", "1", 10000n, false],
  ["vivo com quantidade sem valor", "", "100.00", null, null, true],
  ["zero vivo", "0.00", "100.00", "1", 0n, false],
  ["histórico sem valor", null, "", null, null, true],
] as const;

for (const [name, live, historical, quantity, amount, partial] of hybridCases) {
  test(`T-MO-03 · G2 · ${name}`, () => {
    const cls = classification([], { archiveItems: [{ itemKey: "6|22", group: "L1" }] });
    const hybrid = card({ archiveRecordId: "rec-1", archiveSourceKey: "ve-1", archiveSourceSystem: LEGACY_ARCHIVE_SOURCE_SYSTEM });
    const out = project(facts({
      charges: live === null ? [] : [charge({ totalAmount: live })],
      archive: new Map([["rec-1", archive()]]),
      archiveItems: historical === null ? [] : [item({
        quantity: historical === "250.00" ? "3" : "1", amount: historical,
      })],
    }), context({ classification: cls }), [hybrid]).get("p1");
    assert.ok(out);
    assert.deepEqual([out.cells.l1Quantity, out.cells.l1Amount], [quantity, amount]);
    assert.equal(out.partialPairGroups.includes("L1"), partial);
  });
}

// G1 20:17 · unidade de dinheiro do acervo: veiculos_itens.vei_valtotal chega em REAIS (texto na
// unidade da fonte, como o acervo grava). A projeção converte UMA vez, na leitura, com o conversor
// exato do carregador do acervo (decimalToCents, sem ponto flutuante): "25", "25.00" e "25,00"
// dão os mesmos 2500 centavos; ilegível na fonte → par vazio com cobertura parcial, sem inventar.
const archiveAmountCases = [
  ["inteiro na fonte", "25", 2500n, false],
  ["duas casas na fonte", "25.00", 2500n, false],
  ["vírgula na fonte", "25,00", 2500n, false],
  ["zero preservado", "0", 0n, false],
  ["três casas é ilegível", "12.345", null, true],
  ["não numérico é ilegível", "abc", null, true],
] as const;

for (const [name, source, amount, partial] of archiveAmountCases) {
  test(`T-MO-03 · G1 · valor arquivado em reais vira centavos na leitura · ${name}`, () => {
    const cls = classification([], { archiveItems: [{ itemKey: "6|22", group: "L4" }] });
    const out = project(facts({
      archive: new Map([["rec-1", archive()]]),
      archiveItems: [item({ quantity: "1", amount: source })],
    }), context({ classification: cls }), [archiveCard]).get("rec-1");
    assert.ok(out);
    assert.equal(out.cells.l4Amount, amount);
    assert.equal(out.partialPairGroups.includes("L4"), partial);
  });
}

const m03Inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [table, column, description, usage] = line.split(";");
    return { itemId: table + "." + column, description: description!, usage: usage! };
  });
const m03Manifest = Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [table, table === "veiculos_itens" ? 1 : 0])) as M03ArchiveSource["manifest"];

const producerAmountCases = [
  ["25,00", "25,00", 2500n],
  ["0,01", "0,01", 1n],
  ["1.234,56", "1234.56", 123456n],
  ["0", "0", 0n],
  ["2500", "2500", 250000n],
] as const;

for (const [archiveText, m03Text, expected] of producerAmountCases) {
  test(`T-MO-03 · G1 · leitores dos dois produtores preservam ${archiveText} reais`, async () => {
    const source = {
      vei_id: "7", vei_id_veic: "ve-1", vei_empresa: "6", vei_item: "22",
      vei_quant_cobrada: "1", vei_apagado: "N",
    };
    const archiveTx = {
      $executeRaw: async () => 1,
      historicalRecord: {
        create: async ({ data }: { data: Prisma.HistoricalRecordUncheckedCreateInput }) => data,
      },
    };
    const writer = new PrismaLegacyArchiveRepository({
      $transaction: async (work: (tx: typeof archiveTx) => Promise<unknown>) => work(archiveTx),
    } as unknown as PrismaClient);
    const legacy = await writer.createRecord(ORG, {
      sourceTable: "veiculos_itens", sourceKey: "7", recordClass: "historical", periodState: "historical",
      payload: { ...source, vei_valtotal: archiveText },
    });
    const itemColumns = m03Inventory.filter(({ itemId }) => itemId.startsWith("veiculos_itens."));
    const raw = Object.fromEntries(itemColumns.map(({ itemId }) => [itemId.split(".")[1]!, null]));
    const [m03] = composeM03Archive(LEGACY_ARCHIVE_SOURCE_SYSTEM, {
      inventory: m03Inventory, manifest: m03Manifest,
      rows: { veiculos_itens: [{ ...raw, ...source, vei_valtotal: m03Text }] },
    }, new Map(), new Map(), { "6": "branch-6" });
    assert.ok(m03);
    assert.equal((legacy.payload as Prisma.JsonObject).vei_valtotal, archiveText);
    assert.equal(m03.record.payload.vei_valtotal, expected.toString());
    assert.ok(m03.record.recordMaps.some((map) => map.sourceTable === m03.record.sourceTable && map.sourceKey === m03.record.sourceKey));

    const samples = [
      { name: "arquivo direto", payload: legacy.payload, system: legacy.source_system, version: legacy.payload_schema_version, batch: legacy.import_batch_id, m03: false, expected },
      { name: "M03", payload: m03.record.payload, system: m03.record.sourceSystem, version: m03.record.payloadSchemaVersion, batch: "m03-batch", m03: true, expected },
      { name: "lote sem prova", payload: m03.record.payload, system: m03.record.sourceSystem, version: m03.record.payloadSchemaVersion, batch: "unknown-batch", m03: false, expected: null },
      { name: "sistema sem prova", payload: legacy.payload, system: "unknown", version: legacy.payload_schema_version, batch: null, m03: false, expected: null },
    ];
    const observed = [];
    for (const sample of samples) {
      const tx = {
        async $queryRaw(sql: TemplateStringsArray) {
          if (sql.join("").includes("jsonb_build_object")) return [{
            record_id: "rec-1", tenant_id: ORG, source_key: "ve-1", source_system: sample.system, fields: { confirmed: "S", companyKey: "6", yardKey: "3" },
          }];
          return [{
            record_id: "item-7", tenant_id: ORG, source_table: "veiculos_itens", payload: sample.payload,
            source_system: sample.system, payload_schema_version: sample.version,
            import_batch_id: sample.batch, m03_item: sample.m03,
          }];
        },
      } as unknown as Parameters<typeof readMonthlyAuthorityProjection>[0];
      const rows = await readMonthlyAuthorityProjection(tx, {
        ...context({ classification: classification([], { archiveItems: [{ itemKey: "6|22", group: "L4" }] }) }),
        actorUserId: null,
      }, [{ rowId: "rec-1", archive: { recordId: "rec-1", sourceKey: "ve-1", sourceSystem: sample.system } }]);
      const out = rows.get("rec-1");
      assert.ok(out);
      observed.push({
        name: sample.name,
        quantity: out.cells.l4Quantity,
        cents: out.cells.l4Amount,
        partial: out.partialPairGroups.includes("L4"),
      });
    }
    assert.deepEqual(observed, samples.map((sample) => ({
      name: sample.name,
      quantity: sample.expected === null ? null : "1",
      cents: sample.expected,
      partial: sample.expected === null,
    })));
  });
}

test("T-MO-03 · adicional com catálogo sem mapa publicado não preenche par (PARADA: L3–L7 vazios)", () => {
  const out = one(facts({
    charges: [charge({ kind: "ADDITIONAL", serviceCatalogId: "cat-3", quantity: "1.00", totalAmount: "90.00" })],
  }));
  assert.equal(out.cells.l3Quantity, null);
  assert.equal(out.cells.l3Amount, null);
});

test("T-MO-03 · classificação de outra organização não se aplica", () => {
  const out = one(facts({
    charges: [charge({ kind: "ADDITIONAL", serviceCatalogId: "cat-3", totalAmount: "90.00" })],
  }), context({ classification: { ...classification([{ itemKey: "cat-3", group: "L3" }]), organizationId: OTHER_ORG } }));
  assert.equal(out.cells.l3Amount, null);
});

test("T-MO-03 · classificação validada projeta par e rótulos; default preservado; L7 vazio por configuração", () => {
  const cls = classification([{ itemKey: "cat-3", group: "L3" }], {
    labels: { L3: "Deslocamento (a partir de 60 km)", L7: "" },
  });
  const out = one(facts({
    charges: [charge({ kind: "ADDITIONAL", serviceCatalogId: "cat-3", quantity: "1.00", totalAmount: "90.00" })],
  }), context({ classification: cls }));
  assert.equal(out.cells.l3Quantity, "1");
  assert.equal(out.cells.l3Amount, 9000n);
  const labels = resolveMonthlyAuthorityGroupLabels(context({ classification: cls }));
  assert.equal(labels.L3, "Deslocamento (a partir de 60 km)");
  assert.equal(labels.L7, "");
  assert.equal(labels.L1, "Acionamento de Guincho");
  assert.equal(labels.L2, "Diária");
});

test("T-MO-03/M-MO-03 · item ambíguo deixa os slots disputados vazios (vivo e arquivado)", () => {
  // Vivo: mesmo catálogo reivindicado por L4 e L5.
  const cls = classification([
    { itemKey: "cat-22", group: "L4" },
    { itemKey: "cat-22", group: "L5" },
    { itemKey: "cat-ok", group: "L6" },
  ]);
  const out = one(facts({
    charges: [
      charge({ kind: "ADDITIONAL", serviceCatalogId: "cat-22", quantity: "1.00", totalAmount: "70.00" }),
      charge({ kind: "ADDITIONAL", serviceCatalogId: "cat-ok", quantity: "1.00", totalAmount: "15.00" }),
    ],
  }), context({ classification: cls }));
  assert.equal(out.cells.l4Quantity, null, "slot disputado vazio");
  assert.equal(out.cells.l4Amount, null);
  assert.equal(out.cells.l5Quantity, null);
  assert.equal(out.cells.l5Amount, null);
  assert.equal(out.cells.l6Amount, 1500n, "grupo não disputado segue projetado");

  // Arquivado: empresa antiga 6, item 22 sem discriminação na fonte.
  const clsArchive = classification([], {
    archiveItems: [
      { itemKey: "6|22", group: "L4" },
      { itemKey: "6|22", group: "L5" },
    ],
  });
  const archived = project(facts({
    archive: new Map([["rec-1", archive()]]), archiveItems: [item()],
  }), context({ classification: clsArchive }), [archiveCard]).get("rec-1");
  assert.ok(archived);
  assert.equal(archived.cells.l4Amount, null);
  assert.equal(archived.cells.l5Amount, null);
});

test("T-MO-03 · ajuste soma valor ao grupo do encargo ajustado sem inventar quantidade", () => {
  const original = charge({ kind: "REMOVAL", quantity: "1.00", totalAmount: "250.00" });
  const out = one(facts({
    charges: [original, charge({ kind: "ADJUSTMENT", quantity: "1.00", totalAmount: "-50.00", adjustmentOfChargeId: original.id })],
  }));
  assert.equal(out.cells.l1Amount, 20000n);
  assert.equal(out.cells.l1Quantity, "1", "quantidade do ajuste não é somada (sem quantidade própria)");
});

test("T-MO-03 · zeros preservados: grupo presente com valor 0 projeta 0, nunca vazio", () => {
  const out = one(facts({
    charges: [charge({ kind: "DAILY", quantity: "1.00", totalAmount: "0.00" })],
  }));
  assert.equal(out.cells.l2Amount, 0n);
  assert.equal(out.cells.l2Quantity, "1");
  const row = projectMonthlyAuthorityRow({ ...out.cells }, ZONE);
  assert.equal(row.l2Amount, "0,00");
});

test("T-MO-03 · cada lançamento entra em no máximo um par (sem reutilização)", () => {
  const cls = classification([{ itemKey: "cat-3", group: "L3" }]);
  const out = one(facts({
    charges: [
      charge({ kind: "REMOVAL", quantity: "1.00", totalAmount: "250.00" }),
      charge({ kind: "DAILY", quantity: "2.00", totalAmount: "60.00" }),
      charge({ kind: "ADDITIONAL", serviceCatalogId: "cat-3", quantity: "1.00", totalAmount: "90.00" }),
    ],
  }), context({ classification: cls }));
  const { cells } = out;
  assert.equal(cells.l1Amount, 25000n);
  assert.equal(cells.l2Amount, 6000n);
  assert.equal(cells.l3Amount, 9000n);
  const total = [cells.l1Amount, cells.l2Amount, cells.l3Amount, cells.l4Amount, cells.l5Amount, cells.l6Amount, cells.l7Amount]
    .reduce((sum: bigint, value) => sum + (value ?? 0n), 0n);
  assert.equal(total, 40000n, "soma dos pares == soma dos encargos, cada um uma vez");
});

test("T-MO-03 · quantidade decimal exata (viva e arquivada), sem milhar", () => {
  const live = one(facts({ charges: [charge({ kind: "REMOVAL", quantity: "2.50", totalAmount: "10.00" })] }));
  assert.equal(live.cells.l1Quantity, "2.5");
  const row = projectMonthlyAuthorityRow({ ...live.cells }, ZONE);
  assert.equal(row.l1Quantity, "2,5");

  const cls = classification([], { archiveItems: [{ itemKey: "6|22", group: "L4" }] });
  const archived = project(
    facts({ archive: new Map([["rec-1", archive()]]), archiveItems: [item({ quantity: "3,5" })] }),
    context({ classification: cls }),
    [archiveCard],
  ).get("rec-1");
  assert.ok(archived);
  assert.equal(archived.cells.l4Quantity, "3.5");
  assert.equal(archived.cells.l4Amount, 1500n);
});

test("T-MO-03 · item arquivado: sem classificação nada preenche; apagado não entra; valor sem quantidade não ganha quantidade", () => {
  const parent = new Map([["rec-1", archive()]]);
  const withoutMap = project(facts({ archive: parent, archiveItems: [item({ itemCode: "9" })] }), context(), [archiveCard]).get("rec-1");
  assert.ok(withoutMap);
  for (const group of ["l1", "l2", "l3", "l4", "l5", "l6", "l7"] as const) {
    assert.equal(withoutMap.cells[`${group}Amount`], null);
  }

  const cls = classification([], { archiveItems: [{ itemKey: "6|22", group: "L4" }] });
  const deleted = project(facts({
    archive: parent, archiveItems: [item({ deleted: true })],
  }), context({ classification: cls }), [archiveCard]).get("rec-1");
  assert.ok(deleted);
  assert.equal(deleted.cells.l4Amount, null, "item apagado não classificado");

  const noQuantity = project(
    facts({ archive: parent, archiveItems: [item({ quantity: null, amount: "15.00" })] }),
    context({ classification: cls }),
    [archiveCard],
  ).get("rec-1");
  assert.ok(noQuantity);
  assert.equal(noQuantity.cells.l4Amount, null, "histórico incompleto não preenche metade do par");
  assert.deepEqual(noQuantity.partialPairGroups, ["L4"]);
  assert.equal(noQuantity.cells.l4Quantity, null, "quantidade não inventada");
});

test("T-MO-03/T-MO-11 · G2 · filhos do acervo pertencem à ficha da mesma empresa", () => {
  const cls = classification([], { archiveItems: [{ itemKey: "6|22", group: "L4" }] });
  const otherCard = { ...archiveCard, rowId: "rec-8", archiveRecordId: "rec-8" };
  const out = project(facts({
    archive: new Map([["rec-1", archive()], ["rec-8", archive({ companyKey: "8" })]]),
    archiveItems: [item({ quantity: "1", amount: "250.00", notes: "guincho da empresa 6" })],
    archiveCte: [cte()],
  }), context({ classification: cls }), [archiveCard, otherCard]);
  const owner = out.get("rec-1")!;
  const other = out.get("rec-8")!;
  assert.deepEqual([owner.cells.l4Quantity, owner.cells.l4Amount, owner.cells.notes, owner.cells.transportDocumentNumber],
    ["1", 25000n, "guincho da empresa 6", "9001"]);
  assert.deepEqual([other.cells.l4Quantity, other.cells.l4Amount, other.cells.notes, other.cells.transportDocumentNumber],
    [null, null, null, null]);
  assert.equal(owner.archiveCoveragePartial, false);
  assert.equal(other.archiveCoveragePartial, true);
});

test("T-MO-11 G1 · dois sistemas com mesma chave, empresa e pátio mantêm filhos próprios", () => {
  const cls = classification([], { archiveItems: [{ itemKey: "6|22", group: "L4" }] });
  const first = { ...archiveCard, archiveSourceSystem: "archive-a" };
  const second = { ...first, rowId: "rec-2", archiveRecordId: "rec-2", archiveSourceSystem: "archive-b" };
  const archiveA = { ...archive(), sourceSystem: "archive-a" };
  const archiveB = { ...archive(), sourceSystem: "archive-b" };
  const itemA = { ...item({ amount: "15.00" }), sourceSystem: "archive-a" };
  const itemB = { ...item({ amount: "25.00" }), sourceSystem: "archive-b" };
  const cteA = { ...cte(), sourceSystem: "archive-a" };
  const cteB = { ...cte({ id: "df-2", number: "9002" }), sourceSystem: "archive-b" };
  const out = project(facts({
    archive: new Map([["rec-1", archiveA], ["rec-2", archiveB]]),
    archiveItems: [itemA, itemB],
    archiveCte: [cteA, cteB],
  }), context({ classification: cls }), [first, second]);
  assert.deepEqual([...out.values()].map(({ cells }) => [cells.l4Amount, cells.transportDocumentNumber]),
    [[1500n, "9001"], [2500n, "9002"]]);
});

test("T-MO-03 · obs do item arquivado entra no grupo classificado, determinística pela chave", () => {
  const cls = classification([], { archiveItems: [{ itemKey: "6|22", group: "L4" }] });
  const out = project(facts({
    archive: new Map([["rec-1", archive()]]),
    archiveItems: [
      item({ id: "item-2", notes: "segundo" }),
      item({ id: "item-1", notes: "" }),
      item({ id: "item-0", notes: "primeiro" }),
    ],
  }), context({ classification: cls }), [archiveCard]).get("rec-1");
  assert.ok(out);
  assert.equal(out.cells.notes, "primeiro", "menor chave com texto elegível; vazio ignorado");
});

// ─────────────────────────────────────────────────────────────────────────────
// T-MO-03/T-MO-11 · observações vivas (comentários vinculados ao item)
// ─────────────────────────────────────────────────────────────────────────────

test("T-MO-03 · obs agrega um trecho por grupo na ordem 1–7 com ' / ', escolha pela chave do comentário", () => {
  const removal = charge({ kind: "REMOVAL", id: "chg-r" });
  const daily = charge({ kind: "DAILY", id: "chg-d" });
  const out = one(facts({
    charges: [removal, daily],
    comments: [
      comment({ id: "cmt-2", chargeId: "chg-r", body: "guincho extra" }),
      comment({ id: "cmt-1", chargeId: "chg-r", body: "   " }),
      comment({ id: "cmt-3", chargeId: "chg-d", body: "diária parcial" }),
      comment({ id: "cmt-4", chargeId: null, body: "solto no processo" }),
    ],
  }));
  assert.equal(out.cells.notes, "guincho extra / diária parcial", "L1 antes de L2; vazio pulado; sem vínculo com item não entra");
});

test("T-MO-11 · obs com número de cartão é mascarada; identificador do próprio processo preservado", () => {
  const removal = charge({ kind: "REMOVAL", id: "chg-r" });
  const out = one(facts({
    charges: [removal],
    comments: [comment({ id: "cmt-1", chargeId: "chg-r", body: "pago no cartão 4111 1111 1111 1111 placa ABC1D23" })],
    processFacts: new Map([["p1", { ownerName: null, driverName: null, identifiers: ["p1", "ABC1D23"] }]]),
  }));
  const notes = out.cells.notes;
  assert.ok(typeof notes === "string");
  assert.ok(!notes.includes("4111 1111 1111"), "cartão mascarado");
  assert.ok(notes.includes("1111"), "últimos dígitos preservados pela política");
  assert.ok(notes.includes("ABC1D23"), "identificador do próprio processo não é mascarado");
});

test("T-MO-11 · portal: notas livres vazias (sem projeção segura autorizada)", () => {
  const removal = charge({ kind: "REMOVAL", id: "chg-r" });
  const out = one(facts({
    charges: [removal],
    comments: [comment({ id: "cmt-1", chargeId: "chg-r", body: "texto livre" })],
  }), context({ surface: "portal", gates: { personal: false, fiscal: false } }));
  assert.equal(out.cells.notes, null);
});

// ─────────────────────────────────────────────────────────────────────────────
// T-MO-11 · dados pessoais
// ─────────────────────────────────────────────────────────────────────────────

test("T-MO-11 · portal conserva os quatro títulos de pessoas vazios, inclusive com gate ligado", () => {
  const out = one(facts({
    roles: [role({ role: "OWNER" }), role({ role: "DRIVER", partyId: "party-2", displayName: "João Souza", documentType: "CNPJ", documentKey: "99888777000166" })],
  }), context({ surface: "portal", gates: { personal: true, fiscal: true } }));
  assert.equal(out.cells.ownerName, null);
  assert.equal(out.cells.ownerDocument, null);
  assert.equal(out.cells.driverName, null);
  assert.equal(out.cells.driverDocument, null);
  assert.deepEqual(out.personalAccessPartyIds, [], "sem trilha no portal");
});

test("T-MO-11/M-MO-11 · console sem parties:read_personal: nome na máscara canônica, documento vazio, sem trilha", () => {
  const out = one(facts({
    roles: [role({ role: "OWNER", displayName: "Maria Silva", documentType: "CPF", documentKey: "12345678901" })],
  }), context({ gates: { personal: false, fiscal: true } }));
  assert.equal(out.cells.ownerName, "M. S.");
  assert.equal(out.cells.ownerDocument, null, "CPF não sai sem gate");
  assert.deepEqual(out.personalAccessPartyIds, []);
});

test("T-MO-11 · console com gate: nome cru, CPF do OWNER e CNPJ do DRIVER distintos, trilha com finalidade", () => {
  const out = one(facts({
    roles: [
      role({ role: "OWNER", partyId: "party-o", displayName: "Maria Silva", documentType: "CPF", documentKey: "12345678901" }),
      role({ role: "DRIVER", partyId: "party-d", displayName: "João Souza", documentType: "CNPJ", documentKey: "99888777000166" }),
    ],
  }));
  assert.equal(out.cells.ownerName, "Maria Silva");
  assert.equal(out.cells.ownerDocument, "12345678901");
  assert.equal(out.cells.driverName, "João Souza");
  assert.equal(out.cells.driverDocument, "99888777000166");
  assert.notEqual(out.cells.driverDocument, out.cells.ownerDocument, "documento do condutor diferente do proprietário");
  assert.deepEqual(out.personalAccessPartyIds, ["party-o", "party-d"]);
  assert.equal(MONTHLY_PROJECTION_PERSONAL_PURPOSE, "monthly_authority_information");
});

test("T-MO-11 · sem papel: nome cai no snapshot do processo e depois na ficha; documento exige papel pertinente", () => {
  const fallback = one(facts({
    processFacts: new Map([["p1", { ownerName: "José Pinto", driverName: null, identifiers: [] }]]),
  }));
  assert.equal(fallback.cells.ownerName, "José Pinto");
  assert.equal(fallback.cells.ownerDocument, null, "documento sem papel/trilha → vazio");
  assert.deepEqual(fallback.personalAccessPartyIds, []);

  const archived = project(facts({
    archive: new Map([["rec-1", archive({ ownerName: "Ana Neri", driverName: "Beto Dias" })]]),
  }), context(), [archiveCard]).get("rec-1");
  assert.ok(archived);
  assert.equal(archived.cells.ownerName, "Ana Neri", "nome arquivado sob gate");
  assert.equal(archived.cells.driverName, "Beto Dias");

  const archivedNoGate = project(facts({
    archive: new Map([["rec-1", archive({ ownerName: "Ana Neri" })]]),
  }), context({ gates: { personal: false, fiscal: true } }), [archiveCard]).get("rec-1");
  assert.ok(archivedNoGate);
  assert.equal(archivedNoGate.cells.ownerName, "A. N.", "nome arquivado mascarado sem gate");
});

test("T-MO-11 · papel encerrado perde para o vigente; PAYER/RECIPIENT não substituem OWNER/DRIVER", () => {
  const out = one(facts({
    roles: [
      role({ id: "r-old", role: "OWNER", partyId: "p-old", displayName: "Proprietário Antigo", effectiveAt: new Date("2026-01-01T00:00:00Z"), endedAt: new Date("2026-06-01T00:00:00Z") }),
      role({ id: "r-new", role: "OWNER", partyId: "p-new", displayName: "Proprietário Atual", effectiveAt: new Date("2026-07-01T00:00:00Z") }),
      role({ id: "r-pay", role: "PAYER", partyId: "p-pay", displayName: "Pagador Terceiro", documentType: "CPF", documentKey: "11122233344" }),
      role({ id: "r-rec", role: "RECIPIENT", partyId: "p-rec", displayName: "Quem Retira" }),
    ],
  }));
  assert.equal(out.cells.ownerName, "Proprietário Atual");
  assert.equal(out.cells.driverName, null, "condutor não é pagador nem destinatário");
  assert.equal(out.cells.driverDocument, null);
  assert.deepEqual(out.personalAccessPartyIds, ["p-new"]);
});

test("T-MO-11 · documento só CPF/CNPJ: FOREIGN/NONE sem documento pertinente fica vazio; documents[] pertinente é usado", () => {
  const foreign = one(facts({
    roles: [role({ documentType: "FOREIGN", documentKey: "PASS123", documents: [] })],
  }));
  assert.equal(foreign.cells.ownerDocument, null);

  const viaList = one(facts({
    roles: [role({ documentType: "NONE", documentKey: null, documents: [{ type: "RG", value: "1234567" }, { type: "CPF", value: "12345678901" }] })],
  }));
  assert.equal(viaList.cells.ownerDocument, "12345678901");
});

// ─────────────────────────────────────────────────────────────────────────────
// T-MO-11 · documento fiscal
// ─────────────────────────────────────────────────────────────────────────────

test("T-MO-11 · portal sem gate fiscal omite link e chave alternativa do DF-e manual vigente", () => {
  const url = "https://dfe.prefeitura.sp.gov.br/consulta/1";
  for (const documentUrl of [url, null]) {
    const out = project(facts({
      manualDocuments: [fm({ documentUrl, accessKey: "1".repeat(44) })],
    }), context({ surface: "portal", gates: { personal: false, fiscal: false } }));
    assert.equal(out.get("p1")?.cells.fiscalNumber, "2002");
    assert.equal(out.get("p1")?.cells.fiscalLink1, null);
  }
});

test("T-MO-11 · console sem ator mascara proprietário e omite CPF mesmo com gate pessoal", async () => {
  const tx = {
    async $queryRaw(sql: TemplateStringsArray) {
      if (!sql.join("").includes("FROM process_party_roles")) return [];
      return [{
        process_id: "p1", id: "role1", party_id: "party1", role: "OWNER",
        snapshot: { displayName: "Ana Neri", documentType: "CPF", documentKey: "12345678901" },
        effective_at: new Date(0), ended_at: null,
      }];
    },
  } as unknown as Parameters<typeof readMonthlyAuthorityProjection>[0];
  const rows = await readMonthlyAuthorityProjection(tx, {
    tenantId: ORG, surface: "console", actorUserId: null,
    gates: { personal: true, fiscal: false }, allowedYardIds: YARDS,
  }, [{ rowId: "r1", processId: "p1" }]);
  const out = rows.get("r1");
  assert.ok(out);
  assert.equal(out.cells.ownerDocument, null);
  assert.equal(out.cells.ownerName, "A. N.");
  assert.deepEqual(out.personalAccessPartyIds, []);
});

test("T-MO-11 · console sem fiscal_documents:read: células fiscais vazias", () => {
  const out = one(facts({
    fiscalDocuments: [fd({ accessKey: "35062360343907000135550010000010011000001006", number: "1001" })],
    manualDocuments: [fm({ documentType: "CTE", documentNumber: "9001" })],
  }), context({ gates: { personal: true, fiscal: false } }));
  assert.equal(out.cells.fiscalKey, null);
  assert.equal(out.cells.fiscalNumber, null);
  assert.equal(out.cells.fiscalIssueDate, null);
  assert.equal(out.cells.fiscalNotes, null);
  assert.equal(out.cells.transportDocumentNumber, null);
  assert.equal(out.cells.fiscalLink1, null);
});

test("T-MO-11 · DF-e confirmado único projeta o conjunto da mesma fonte; rascunho, rejeitado e cancelado fora", () => {
  const issued = new Date("2026-11-05T13:00:00Z");
  const out = one(facts({
    fiscalDocuments: [
      fd({ status: "DRAFT", number: "9999", accessKey: null, issuedAt: issued }),
      fd({ status: "REJECTED", number: "8888", issuedAt: issued }),
      fd({ status: "CONFIRMED", cancelled: true, number: "7777", issuedAt: issued }),
      fd({ status: "CONFIRMED", number: "1001", accessKey: "35062360343907000135550010000010011000001006", issuedAt: issued }),
    ],
  }));
  assert.equal(out.cells.fiscalKey, "35062360343907000135550010000010011000001006");
  assert.equal(out.cells.fiscalNumber, "1001");
  assert.equal(out.cells.fiscalIssueDate, issued);
  assert.equal(out.cells.fiscalNotes, null, "rejeição do automático não tem equivalência com Obs. do DF-e");
});

test("T-MO-11 · candidatos distintos sem principal inequívoco: campos singulares vazios (sem pegar o primeiro)", () => {
  const out = one(facts({
    fiscalDocuments: [
      fd({ number: "1001", accessKey: "11111111111111111111111111111111111111111111" }),
      fd({ number: "1002", accessKey: "22222222222222222222222222222222222222222222" }),
    ],
  }));
  assert.equal(out.cells.fiscalKey, null);
  assert.equal(out.cells.fiscalNumber, null);
  assert.equal(out.cells.fiscalIssueDate, null);
});

test("T-MO-11 G4 · DF-e ativos sem chave e de mesmo número deixam células vazias nas duas ordens", () => {
  const first = fm({ documentNumber: "77", issueDate: "2026-11-05", notes: "Nota A", documentUrl: "https://dfe.gov.br/a" });
  const second = fm({ documentNumber: "77", issueDate: "2026-11-06", notes: "Nota B", documentUrl: "https://dfe.gov.br/b" });
  for (const manualDocuments of [[first, second], [second, first]]) {
    const { cells } = one(facts({ manualDocuments }));
    assert.deepEqual([cells.fiscalKey, cells.fiscalNumber, cells.fiscalIssueDate, cells.fiscalNotes, cells.fiscalLink1],
      [null, null, null, null, null]);
  }
});

test("T-MO-11 · evidências do mesmo documento deduplicadas por identidade fiscal; automático preferido", () => {
  const key = "35062360343907000135550010000010011000001006";
  const issued = new Date("2026-11-05T13:00:00Z");
  const out = one(facts({
    fiscalDocuments: [fd({ number: "1001", accessKey: key, issuedAt: issued })],
    manualDocuments: [fm({ documentNumber: "1001", accessKey: key, issueDate: "2026-11-05", notes: "nota relançada" })],
  }));
  assert.equal(out.cells.fiscalNumber, "1001");
  assert.equal(out.cells.fiscalIssueDate, issued, "conjunto vem da fonte automática (identidade comprovada)");
  assert.equal(out.cells.fiscalNotes, null, "obs do manual não se mistura à fonte automática");
});

test("T-MO-11 · manual vigente: número preserva zeros, emissão civil, obs mascarada, link autorizado na coluna 39", () => {
  const out = one(facts({
    manualDocuments: [fm({
      documentNumber: "000123456", accessKey: null, issueDate: "2026-11-05",
      documentUrl: "https://dfe.prefeitura.sp.gov.br/consulta/1", notes: "pago 4111 1111 1111 1111",
    })],
  }));
  assert.equal(out.cells.fiscalNumber, "000123456", "texto com zeros e comprimento");
  assert.equal(out.cells.fiscalIssueDate, "2026-11-05");
  assert.ok(typeof out.cells.fiscalNotes === "string" && !out.cells.fiscalNotes.includes("4111 1111 1111"));
  assert.equal(out.cells.fiscalLink1, "https://dfe.prefeitura.sp.gov.br/consulta/1");
  const row = projectMonthlyAuthorityRow({ ...out.cells }, ZONE);
  assert.equal(row.fiscalIssueDate, "05/11/2026", "data civil formatada no fuso da competência");
});

test("T-MO-11 · manual anulado fora; portal recebe só metadados (chave, número, emissão, CT-e), sem obs e sem links", () => {
  const f = facts({
    manualDocuments: [fm({ documentType: "CTE", documentNumber: "9001", voided: true })],
  });
  const voided = one(f);
  assert.equal(voided.cells.transportDocumentNumber, null, "CT-e anulado não entra");

  const portalOut = one(facts({
    fiscalDocuments: [fd({ number: "1001", accessKey: "35062360343907000135550010000010011000001006" })],
    manualDocuments: [fm({ documentType: "CTE", documentNumber: "9001", documentUrl: "https://dfe.prefeitura.sp.gov.br/x", notes: "livre" })],
  }), context({ surface: "portal", gates: { personal: false, fiscal: false } }));
  assert.equal(portalOut.cells.fiscalNumber, "1001");
  assert.equal(portalOut.cells.fiscalKey, "35062360343907000135550010000010011000001006");
  assert.equal(portalOut.cells.transportDocumentNumber, "9001");
  assert.equal(portalOut.cells.fiscalNotes, null, "nota livre não sai no portal");
  assert.equal(portalOut.cells.fiscalLink1, null, "link não sai no portal");
});

test("T-MO-11/M-MO-12 · placa igual em dois processos: CT-e só no processo com vínculo", () => {
  const pool = facts({
    fiscalDocuments: [
      fd({ processId: "p1", documentType: "CTE", number: "9001", accessKey: null }),
      fd({ processId: "p1", documentType: "NFSE", number: "1001", accessKey: null }),
    ],
  });
  const out = project(pool, context(), [
    { rowId: "p1", processId: "p1" },
    { rowId: "p2", processId: "p2" },
  ]);
  assert.equal(out.get("p1")?.cells.transportDocumentNumber, "9001");
  assert.equal(out.get("p2")?.cells.transportDocumentNumber, null, "CT-e não vaza para o processo vizinho de mesma placa");
  assert.equal(out.get("p2")?.cells.fiscalNumber, null);
});

test("T-MO-11 · CT-e fora do pátio autorizado não entra; NFSE confirmado não alimenta coluna de CT-e", () => {
  const outScope = one(facts({
    fiscalDocuments: [fd({ documentType: "CTE", number: "9001", yardId: "yard-z" })],
  }));
  assert.equal(outScope.cells.transportDocumentNumber, null);

  const outType = one(facts({
    fiscalDocuments: [fd({ documentType: "NFSE", number: "1001" })],
  }));
  assert.equal(outType.cells.transportDocumentNumber, null);
});

test("T-MO-11 · CT-e do acervo: df_id_veic direto com empresa e escopo coincidentes, Confirmada e ativo", () => {
  const cls = context();
  const base = { archive: new Map([["rec-1", archive({ companyKey: "6", yardKey: "3" })]]) };

  const ok = project(facts({ ...base, archiveCte: [cte()] }), cls, [archiveCard]).get("rec-1");
  assert.equal(ok?.cells.transportDocumentNumber, "9001");

  for (const [label, row] of [
    ["apagado", cte({ deleted: true })],
    ["não confirmada", cte({ confirmed: false })],
    ["empresa divergente", cte({ companyKey: "7" })],
    ["pátio divergente", cte({ yardKey: "4" })],
    ["tipo NFS-e", cte({ typeCode: "NFS-e" })],
  ] as const) {
    const out = project(facts({ ...base, archiveCte: [row] }), cls, [archiveCard]).get("rec-1");
    assert.equal(out?.cells.transportDocumentNumber, null, label);
  }

  // Vínculo por ficha: CT-e de outra ficha (cardKey diverso) não entra.
  const other = project(facts({ ...base, archiveCte: [cte({ cardKey: "ve-2" })] }), cls, [archiveCard]).get("rec-1");
  assert.equal(other?.cells.transportDocumentNumber, null, "df_id_veic de outra ficha");
});

test("T-MO-11 · acervo completa DF-e ausente do representante vivo; ficha não confirmada não projeta", () => {
  const confirmed = project(facts({
    archive: new Map([["rec-1", archive({
      confirmed: true, fiscalKey: "35062360343907000135550010000010011000001006",
      fiscalNumber: "0123", fiscalIssueDate: "2020-05-01", fiscalNotes: "obs antiga",
    })]]),
  }), context(), [archiveCard]).get("rec-1");
  assert.equal(confirmed?.cells.fiscalKey, "35062360343907000135550010000010011000001006");
  assert.equal(confirmed?.cells.fiscalNumber, "0123");
  assert.equal(confirmed?.cells.fiscalIssueDate, "2020-05-01");
  assert.equal(confirmed?.cells.fiscalNotes, "obs antiga");

  const unconfirmed = project(facts({
    archive: new Map([["rec-1", archive({ confirmed: false, fiscalKey: "35062360343907000135550010000010011000001006", fiscalNumber: "0123" })]]),
  }), context(), [archiveCard]).get("rec-1");
  assert.equal(unconfirmed?.cells.fiscalKey, null);
  assert.equal(unconfirmed?.cells.fiscalNumber, null);

  // Vivo ambíguo não é resolvido pelo acervo: continua vazio.
  const ambiguous = project(facts({
    archive: new Map([["rec-1", archive({ fiscalNumber: "0123" })]]),
    fiscalDocuments: [fd({ number: "1", accessKey: "11111111111111111111111111111111111111111111" }), fd({ number: "2", accessKey: "22222222222222222222222222222222222222222222" })],
  }), context(), [{ ...archiveCard, processId: "p1" }]).get("rec-1");
  assert.equal(ambiguous?.cells.fiscalNumber, null);
});

test("T-MO-11 · links: caminho/anexo, http, domínio não gov e credencial ficam vazios; chave só na coluna 39", () => {
  const key44 = "35062360343907000135550010000010011000001006";
  const out = project(facts({
    archive: new Map([["rec-1", archive({
      links: [
        "arquivos/dfe/nota.pdf",                       // caminho de anexo → vazio
        "http://dfe.prefeitura.sp.gov.br/x",            // sem TLS → vazio
        `https://dfe.prefeitura.sp.gov.br/y`,           // autorizado → coluna 39
        "https://not-gov.example.com/z",                // domínio não autorizado → vazio
      ],
    })]]),
  }), context(), [archiveCard]).get("rec-1");
  assert.equal(out?.cells.fiscalLink1, null, "caminho de anexo não prova URL exportável");
  assert.equal(out?.cells.fiscalLink2, null);
  assert.equal(out?.cells.fiscalLink3, "https://dfe.prefeitura.sp.gov.br/y");
  assert.equal(out?.cells.fiscalLink4, null);

  // Slots históricos exatos: coluna 40 recebe o slot 2 autorizado; chave de 44 dígitos só vale na coluna 39.
  const slots = project(facts({
    archive: new Map([["rec-1", archive({ links: [key44, "https://a.gov.br/1", key44, "https://credencial:senha@a.gov.br/2"] })]]),
  }), context(), [archiveCard]).get("rec-1");
  assert.equal(slots?.cells.fiscalLink1, key44, "coluna 39 é 'Link DF-e / Chave'");
  assert.equal(slots?.cells.fiscalLink2, "https://a.gov.br/1", "coluna 40 segue o slot histórico exato");
  assert.equal(slots?.cells.fiscalLink3, null, "chave não vale nas colunas 41/42 (Link DF-e)");
  assert.equal(slots?.cells.fiscalLink4, null, "URL com credencial não é autorizada");
});

test("T-MO-11 · documento manual nativo fornece no máximo o primeiro link; colunas 40–42 só do acervo", () => {
  const out = one(facts({
    manualDocuments: [fm({ documentUrl: "https://dfe.prefeitura.sp.gov.br/consulta/1" })],
  }));
  assert.equal(out.cells.fiscalLink1, "https://dfe.prefeitura.sp.gov.br/consulta/1");
  assert.equal(out.cells.fiscalLink2, null);
  assert.equal(out.cells.fiscalLink3, null);
  assert.equal(out.cells.fiscalLink4, null);
});

test("T-MO-11 · isolamento da projeção: fatos de outro processo/organização não alcançam a linha", () => {
  const out = project(facts({
    charges: [charge({ processId: "p-outro", kind: "REMOVAL", totalAmount: "500.00" })],
    roles: [role({ processId: "p-outro", displayName: "Outra Pessoa", partyId: "party-x" })],
    comments: [comment({ processId: "p-outro", chargeId: "chg-x", body: "de outro processo" })],
    fiscalDocuments: [fd({ processId: "p-outro", number: "5555" })],
    manualDocuments: [fm({ processId: "p-outro", documentType: "CTE", documentNumber: "7777" })],
  }), context(), [{ rowId: "p1", processId: "p1" }]).get("p1");
  assert.ok(out);
  assert.equal(out.cells.l1Amount, null);
  assert.equal(out.cells.ownerName, null);
  assert.equal(out.cells.notes, null);
  assert.equal(out.cells.fiscalNumber, null);
  assert.equal(out.cells.transportDocumentNumber, null);
  assert.deepEqual(out.personalAccessPartyIds, []);
});

test("T-MO-11/N1 CT-e com o mesmo número só converge pela mesma chave", () => {
  const cls = context();
  const first = fd({ documentType: "CTE", number: "9001", accessKey: "1".repeat(44) });
  const second = fd({ documentType: "CTE", number: "9001", accessKey: "2".repeat(44) });
  const withTwoIdentities = project(facts({ fiscalDocuments: [first, second] }), cls).get("p1");
  assert.equal(withTwoIdentities?.cells.transportDocumentNumber, null);
  const sameIdentity = fm({ documentType: "CTE", documentNumber: "9001", accessKey: first.accessKey });
  const withTwoSources = project(facts({ fiscalDocuments: [first], manualDocuments: [sameIdentity] }), cls).get("p1");
  assert.equal(withTwoSources?.cells.transportDocumentNumber, "9001");
});

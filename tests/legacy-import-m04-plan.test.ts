import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileLegacyM04ColumnPlan, legacyM04MoneyToCents } from "../src/modules/legacy-import/importers/m04.js";

const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
const rows = lines.map((line) => {
  const [itemId, , origin, description, , usage] = line.split(";");
  return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
});
test("M04 censo financeiro tem 191 colunas e 14 tabelas", () => {
  const plan = compileLegacyM04ColumnPlan(rows);
  assert.equal(plan.length, 191);
  assert.equal(new Set(plan.map((row) => row.table)).size, 14);
  assert.throws(() => compileLegacyM04ColumnPlan(rows.slice(1)), /count/);
});
test("M04 preserva centavos exatos e não inventa valor vazio", () => {
  assert.equal(legacyM04MoneyToCents("9007199254740993,21"), 900719925474099321n);
  assert.equal(legacyM04MoneyToCents(""), null);
  assert.throws(() => legacyM04MoneyToCents("1,234"));
});

test("M04 leitura preserva valores e não inventa valores vazios", async () => {
  const { readLegacyM04Columns } = await import("../src/modules/legacy-import/importers/m04.js");
  const plan = compileLegacyM04ColumnPlan(rows);
  const result = readLegacyM04Columns(plan, "contas", { ct_id: "42", ct_valor: "12,34", ct_obs: "" });
  assert.equal(result.kind, "ready");
  if (result.kind === "ready") {
    assert.equal(result.values.ct_valor, "12,34");
    assert.equal(result.values.ct_obs, "");
    assert.equal(result.values.ct_valorpago, undefined);
  }
  assert.equal(readLegacyM04Columns(plan, "contas", { ct_valor: { nested: true } }).kind, "hold");
  assert.equal(readLegacyM04Columns(plan, "contas", { coluna_desconhecida: "x" }).kind, "hold");
});

test("M04 recusa a substituição de uma coluna por outra desconhecida", () => {
  const changed = rows.map((row, index) => index === 0 ? { ...row, itemId: row.itemId.replace(/\.[^.]+$/, ".campo_inexistente") } : row);
  assert.throws(() => compileLegacyM04ColumnPlan(changed), /legacy_m04_column_unknown/);
});

test("M04 classifica estado conhecido e retém registros de teste e estados desconhecidos", async () => {
  const { classifyLegacyM04Row } = await import("../src/modules/legacy-import/importers/m04.js");
  assert.equal(classifyLegacyM04Row({ table: "contas", state: "open", isTest: false }), "work");
  assert.equal(classifyLegacyM04Row({ table: "contas", state: "closed", isTest: false }), "history");
  assert.equal(classifyLegacyM04Row({ table: "contas", state: "open", isTest: true }), "hold");
  assert.equal(classifyLegacyM04Row({ table: "contas", state: "unknown", isTest: false }), "hold");
});

test("M04 valida manifesto nominal de entradas e saídas", async () => {
  const { validateLegacyM04Entries, LEGACY_M04_ENTRY_IDS } = await import("../src/modules/legacy-import/importers/m04.js");
  assert.deepEqual(validateLegacyM04Entries(LEGACY_M04_ENTRY_IDS), LEGACY_M04_ENTRY_IDS);
  assert.throws(() => validateLegacyM04Entries(LEGACY_M04_ENTRY_IDS.slice(1)), /legacy_m04_entry/);
  assert.throws(() => validateLegacyM04Entries([...LEGACY_M04_ENTRY_IDS.slice(0, -1), "E-999"]), /legacy_m04_entry/);
  assert.throws(() => validateLegacyM04Entries([...LEGACY_M04_ENTRY_IDS.slice(0, -1), LEGACY_M04_ENTRY_IDS[0]!]), /legacy_m04_entry/);
});

test("M04 plano identifica destinos do valor e da chave", async () => {
  const { compileLegacyM04ColumnPlan } = await import("../src/modules/legacy-import/importers/m04.js");
  const plan = compileLegacyM04ColumnPlan(rows);
  const amount = plan.find((row) => row.itemId === "contas.ct_valor");
  assert.equal(amount?.destination, "money_transport");
  const key = plan.find((row) => row.itemId === "contas.ct_id");
  assert.equal(key?.destination, "record_map");
});

test("M04 projeta valor de conta em centavos sem alterar o original e retém sujeira", async () => {
  const { projectLegacyM04AccountAmount } = await import("../src/modules/legacy-import/importers/m04.js");
  assert.deepEqual(projectLegacyM04AccountAmount("12,34"), { kind: "ready", original: "12,34", cents: 1234n });
  assert.deepEqual(projectLegacyM04AccountAmount(""), { kind: "empty", original: "" });
  assert.deepEqual(projectLegacyM04AccountAmount("1,234"), { kind: "hold", reason: "invalid_money", original: "1,234" });
});

test("M04 lê conta sintética e projeta valor sem criar valor ausente", async () => {
  const { projectLegacyM04AccountRow } = await import("../src/modules/legacy-import/importers/m04.js");
  const plan = compileLegacyM04ColumnPlan(rows);
  const valid = projectLegacyM04AccountRow(plan, { ct_id: "42", ct_valor: "12,34" });
  assert.equal(valid.kind, "ready");
  if (valid.kind === "ready") {
    assert.equal(valid.values.ct_valor, "12,34");
    assert.equal(valid.amount?.kind, "ready");
  }
  const missing = projectLegacyM04AccountRow(plan, { ct_id: "42" });
  assert.equal(missing.kind, "ready");
  if (missing.kind === "ready") assert.equal(missing.amount, undefined);
  assert.equal(projectLegacyM04AccountRow(plan, { ct_valor: "1,234" }).kind, "hold");
});

test("M04 exige descrição nas entradas e saídas", async () => {
  const { compileLegacyM04EntryPlan } = await import("../src/modules/legacy-import/importers/m04.js");
  const csv = readFileSync(new URL("../docs/migracao-legado/entradas-saidas-m04.csv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
  const entries = csv.map((line) => { const parts = line.split(";"); return { id: parts[0]!, description: parts[3]! }; });
  assert.equal(compileLegacyM04EntryPlan(entries).length, 23);
  assert.throws(() => compileLegacyM04EntryPlan(entries.map((entry, i) => i === 0 ? { ...entry, description: "" } : entry)), /legacy_m04_entry_destination/);
});

test("M04 rejeita descrição trocada entre entradas", async () => {
  const { compileLegacyM04EntryPlan } = await import("../src/modules/legacy-import/importers/m04.js");
  const csv = readFileSync(new URL("../docs/migracao-legado/entradas-saidas-m04.csv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
  const entries = csv.map((line) => { const parts = line.split(";"); return { id: parts[0]!, description: parts[3]! }; });
  const changed = entries.map((entry, index) => index === 0 ? { ...entry, description: "destino indevido" } : entry);
  assert.throws(() => compileLegacyM04EntryPlan(changed), /legacy_m04_entry_destination/);
});

test("M04 destinos apontam a modelos existentes no esquema Prisma", () => {
  const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  const models = new Set([...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((match) => match[1]));
  const plan = compileLegacyM04ColumnPlan(rows);
  for (const item of plan) {
    assert.ok(models.has(item.targetModel), `${item.itemId}: ${item.targetModel}`);
    if (item.usage !== "sempre_vazia" && item.description.startsWith("trabalho → ") && item.description !== "trabalho → FinancialReconciliationLink") {
      assert.equal(item.targetModel, item.description.split(" → ")[1], item.itemId);
    }
  }
});

test("T-03: todos os campos do inventário têm uma estratégia de execução compatível com a disposição", () => {
  const plan = compileLegacyM04ColumnPlan(rows);
  const expected = new Map([
    ["correspondencia → LegacyRecordMap", "record_map"],
    ["contas.ct_valor", "money_transport"],
  ]);
  for (const field of plan) {
    const disposition = field.usage === "sempre_vazia" ? "structure_only"
      : expected.get(field.itemId) ?? expected.get(field.description) ?? "historical_record";
    assert.equal(field.destination, disposition, field.itemId);
  }
  assert.deepEqual([...new Set(plan.map(({ destination }) => destination))].sort(),
    ["historical_record", "money_transport", "record_map", "structure_only"]);
});

test("T-05/T-31/T-32: split fica no acervo e dados de gateway não entram na projeção financeira", async () => {
  const { prepareM04Archive } = await import("../src/modules/legacy-import/importers/m04.import.js");
  const fixture = {
    patio_split: [{ sourceKey: "split-ficticio", row: { ps_nome_pessoa: null } }],
    contas: [{ sourceKey: "conta-ficticia", row: { ct_valor: "1,25", ct_json: "marcador-de-credencial-ficticia" } }],
  };
  const plan = prepareM04Archive("00000000-0000-4000-8000-000000000001", "legado-ficticio", {
    sourceSnapshot: "1", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance",
  }, {
    inventory: rows, rows: fixture, manifest: { patio_split: 1, contas: 1 }, financialMoney: true,
  }, () => ({}));
  const entries = plan.units.flat();
  const split = entries.find(({ origin }) => origin.table === "patio_split");
  const account = entries.find(({ origin }) => origin.table === "contas");
  assert.equal(split?.record.sourceTable, "m04fin__patio_split");
  assert.equal(split?.money, undefined);
  assert.equal(account?.money?.kind, "hold");
  assert.equal(Object.hasOwn(account?.record.payload ?? {}, "ct_json"), false);
  assert.doesNotMatch(JSON.stringify(entries), /marcador-de-credencial-ficticia/);
});

test("T-66: a entrada técnica M04 recusa operador ou chave ausente antes de chamar o executor", async () => {
  const { LegacyImportService } = await import("../src/modules/legacy-import/legacy-import.service.js");
  const { LegacyImportBatchRunner } = await import("../src/modules/legacy-import/import-batch.runner.js");
  const tenantId = "00000000-0000-4000-8000-000000000001";
  let invoked = 0;
  class RecordingRunner extends LegacyImportBatchRunner {
    override runM04WithRetention(...args: Parameters<InstanceType<typeof LegacyImportBatchRunner>["runM04WithRetention"]>) {
      invoked++;
      return super.runM04WithRetention(...args);
    }
  }
  const executor = new RecordingRunner({} as ConstructorParameters<typeof LegacyImportBatchRunner>[0]);
  const service = new LegacyImportService(executor);
  const actor = { tenantId, userId: "00000000-0000-4000-8000-000000000002", explicitPermissions: true } as const;
  const input = {
    tenantId, sourceSystem: "legado-ficticio", sourceSnapshot: "1", extractorVersion: "1", transformerVersion: "1",
    dictionaryVersion: "1", scope: "finance", columns: [], tables: [], manifest: {},
    m04Projection: { financialMoney: true, inventory: rows, rows: {}, manifest: {} },
  } satisfies Parameters<typeof service.run>[1];
  assert.throws(() => service.run({ ...actor, roles: ["platform_admin"], permissions: [] }, input),
    { statusCode: 403, code: "platform_permission_required" });
  assert.throws(() => service.run({ ...actor, roles: ["finance"], permissions: ["platform:legacy-import:run"] }, input),
    { statusCode: 403, code: "platform_permission_required" });
  assert.equal(invoked, 0);
});

test("M04 soma por tabela em centavos sem arredondamento e exclui linhas de teste", async () => {
  const { sumLegacyM04ByTable } = await import("../src/modules/legacy-import/importers/m04.js");
  assert.deepEqual(sumLegacyM04ByTable([
    { table: "contas", amount: "9007199254740993,21", isTest: false },
    { table: "contas", amount: "-0,01", isTest: false },
    { table: "contas", amount: "999,99", isTest: true },
    { table: "veiculos_custo", amount: "3,25", isTest: false },
    { table: "veiculos_custo", amount: "", isTest: false },
  ]), { contas: "900719925474099320", veiculos_custo: "325" });
  assert.throws(() => sumLegacyM04ByTable([{ table: "contas", amount: "1,001", isTest: false }]), /legacy_m04_money_invalid/);
});

test("M04 agrupa motivos de espera por código fechado sem expor origem ou valor", async () => {
  const { m04HoldDraft } = await import("../src/modules/legacy-import/importers/m04.js");
  assert.deepEqual(m04HoldDraft("contas", "ref-opaca", ["campo_desconhecido", "autor_baixa_ausente", "linha_de_teste"]), [
    { sourceTable: "contas", sourceKeyRef: "ref-opaca", issueCode: "UNKNOWN_CODE", severity: "blocking", reason: "m04_autor_baixa_ausente+campo_desconhecido" },
    { sourceTable: "contas", sourceKeyRef: "ref-opaca", issueCode: "TEST_ROW", severity: "info", reason: "m04_linha_de_teste" },
  ]);
});

test("T-67: cada motivo de espera M04 conserva o código e a severidade do contrato", async () => {
  const { m04HoldDraft } = await import("../src/modules/legacy-import/importers/m04.js");
  const matrix = [
    ["MONEY_UNEXPLAINED", "blocking", [
      "ajuste_sem_predecessor", "caixa_ja_efetivado", "destino_previo_sem_claim", "estorno_ou_cancelamento_de_origem_promovida",
      "periodo_fechado", "predecessor_superado", "revisao_obsoleta", "sobrepagamento", "valor_invalido",
    ]],
    ["AMBIGUOUS_OPEN_STATE", "blocking", ["encerrado_reaparece_aberto"]],
    ["ORPHAN_PARENT", "blocking", ["par_disputado", "par_incompleto", "par_recombinado", "referencia_de_outra_organizacao"]],
    ["UNKNOWN_CODE", "blocking", ["autor_baixa_ambiguo", "autor_baixa_ausente", "campo_desconhecido", "chave_reservada", "forma_pagamento_a_confirmar", "status_desconhecido"]],
    ["UNKNOWN_CODE", "review", ["campo_estrutural_preenchido", "conflito_de_cadastro"]],
    ["DOCUMENTO_INVALIDO", "review", ["documento_invalido"]],
    ["CONTA_BANCARIA_A_CONFIRMAR", "review", ["conta_bancaria_a_confirmar"]],
    ["TEST_ROW", "info", ["linha_de_teste"]],
    ["CREDENTIAL_REMOVED", "info", ["credencial_de_gateway"]],
  ] as const;
  for (const [issueCode, severity, reasons] of matrix) {
    for (const reason of reasons) {
      assert.deepEqual(m04HoldDraft("contas", "ref-opaca", [reason]), [
        { sourceTable: "contas", sourceKeyRef: "ref-opaca", issueCode, severity, reason: `m04_${reason}` },
      ], reason);
    }
  }
  for (const sourceTable of ["pessoas", "auto_socorro"]) {
    assert.deepEqual(m04HoldDraft(sourceTable, "ref-opaca", ["conflito_de_cadastro"]), [
      { sourceTable, sourceKeyRef: "ref-opaca", issueCode: "DUPLICATE_PERSON", severity: "review", reason: "m04_conflito_de_cadastro" },
    ], sourceTable);
  }
  assert.deepEqual(m04HoldDraft("contas", "ref-opaca", [
    "campo_estrutural_preenchido", "autor_baixa_ausente", "campo_estrutural_preenchido",
  ]), [{
    sourceTable: "contas", sourceKeyRef: "ref-opaca", issueCode: "UNKNOWN_CODE", severity: "blocking",
    reason: "m04_autor_baixa_ausente+campo_estrutural_preenchido",
  }]);
  assert.throws(() => m04HoldDraft("contas", "ref-opaca", ["fora_do_catalogo"]), /legacy_m04_hold_motive_invalid/);
});

test("M04 preserva o valor original ao reter uma conta com dinheiro inválido", async () => {
  const { projectLegacyM04AccountRow } = await import("../src/modules/legacy-import/importers/m04.js");
  const result = projectLegacyM04AccountRow(compileLegacyM04ColumnPlan(rows), { ct_id: "42", ct_valor: "1,234" });
  assert.equal(result.kind, "hold");
  if (result.kind === "hold") assert.equal(result.original.ct_valor, "1,234");
});

test("M04 arquiva no acervo privado m04fin__* e persiste espera por referência ausente sem perder o valor", async () => {
  const { archiveLegacyM04 } = await import("../src/modules/legacy-import/importers/m04.import.js");
  const records: { sourceTable: string; sourceKey: string; payload: Record<string, unknown> }[] = [];
  const holds: { issueCode: string; reason: string; severity: string }[] = [];
  const result = await archiveLegacyM04({
    sourceSystem: "synthetic", importBatchId: "00000000-0000-4000-8000-0000000000a1", inventory: rows,
    rows: {
      contas: [
        { sourceKey: "1", row: { ct_id: "1", ct_valor: "12,34", ct_banco: "001", ct_cliente_forn: "9" } },
        { sourceKey: "2", row: { ct_id: "2", ct_valor: "0,01", ct_banco: "001", ct_cliente_forn: "9", ct_emissao: "2020-01-01" } },
      ],
      veiculos_custo: [{ sourceKey: "3", row: { vc_id: "3", vc_valor: "3,25", vc_id_veic: "7" } }],
    },
  }, {
    archive: async (record) => { records.push({ sourceTable: record.sourceTable, sourceKey: record.sourceKey, payload: record.payload as Record<string, unknown> }); },
    persistHold: async (issue) => { holds.push({ issueCode: issue.issueCode, reason: issue.reason, severity: issue.severity }); return { issueId: "h", reused: false }; },
  });
  assert.equal(result.archived, 3);
  assert.equal(records.length, 3);
  assert.equal(records[0]!.sourceTable, "m04fin__contas");
  assert.equal(records[2]!.sourceTable, "m04fin__veiculos_custo");
  assert.equal(records[0]!.payload.ct_valor, "12,34");
  assert.equal(records[2]!.payload.vc_valor, "3,25");
  assert.deepEqual(holds, [{ issueCode: "ORPHAN_PARENT", reason: "m04_par_incompleto", severity: "blocking" }]);
  assert.deepEqual(result.sums, { contas: "1235", veiculos_custo: "325" });
});

test("M04 reaproveita espera aberta de outro lote e conta em heldExisting", async () => {
  const { archiveLegacyM04 } = await import("../src/modules/legacy-import/importers/m04.import.js");
  const result = await archiveLegacyM04({
    sourceSystem: "synthetic", importBatchId: "00000000-0000-4000-8000-0000000000a2", inventory: rows,
    rows: { contas: [{ sourceKey: "1", row: { ct_id: "1", ct_valor: "12,34" } }] },
  }, {
    archive: async () => {},
    persistHold: async () => ({ issueId: "existing", reused: true }),
  });
  assert.equal(result.held, 0);
  assert.equal(result.heldExisting, 1);
});

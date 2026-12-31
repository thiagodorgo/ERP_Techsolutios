// B-LEG-M04-08: a prova da conta sai só das colunas do retrato. O que não se comprova vai para a lista com motivo.
// Todos os dados daqui são sintéticos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { loadLegacyFinance } from "../scripts/legacy-import/load.mjs";
import { createLegacyM04SourceProver } from "../src/modules/legacy-import/importers/m04-source-proof.js";
import { m04MoneyStatus, prepareM04Money, type M04SourceProof } from "../src/modules/legacy-import/importers/m04.import.js";
import { compileLegacyM04ColumnPlan } from "../src/modules/legacy-import/importers/m04.js";

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });
const plan = compileLegacyM04ColumnPlan(inventory);
type Row = Record<string, string | null>;
const forma = (dc_id: string, dc_descricao: string, dc_sigla: string, dc_apagado: string | null = "N") => ({ dc_id, dc_codigo: dc_id, dc_descricao, dc_sigla, dc_apagado });
// Os números não seguem os do sistema antigo de propósito: a tradução vem do cadastro, não de um código fixo.
const documentTypes = [
  forma("51", "Dinheiro", "DN"), forma("52", "Cheque", "CH"), forma("53", " boleto ", "BL"), forma("54", "Cartão de Crédito", "CC"),
  forma("55", "PIX", "PX"), forma("56", "Cartão de Débito", "CD"), forma("57", "Transferência", "TR"), forma("58", "Fatura", "FT"),
  forma("59", "Débito em Conta", "DC"), forma("60", "Bonificação", "BN"), forma("61", "Cartão Fidelidade", "CF"), forma("62", "PIX", "PX", "S"),
  forma("63", "PIX", "PX"), forma("63", "Boleto", "BL"), forma("64", "constructor", "XX"),
];
const accounts = [
  { bc_id: "3", bc_apagado: "N" }, { bc_id: "4", bc_apagado: "S" }, { bc_id: "5", bc_apagado: null }, { bc_id: "6", bc_apagado: "N" }, { bc_id: "6", bc_apagado: "N" },
];
const prove = createLegacyM04SourceProver({ accounts, documentTypes });
const conta = (change: Row = {}): Row => ({
  ct_id: "1", ct_receber_pagar: "R", ct_cliente_forn: "7", ct_banco: "3", ct_emissao: "2026-01-05", ct_vencto: "2026-01-20", ct_valor: "100.00",
  ct_pagto: null, ct_valorpago: null, ct_taxa: null, ct_quitado: "N", ct_baixado_por: null, ct_canc: "N", ct_apagado: "N",
  ct_status_cod: null, ct_status_nome: null, ct_tipdoc: "51", ...change,
});
const PAGA: Row = { ct_quitado: "S", ct_pagto: "2026-02-03", ct_valorpago: "100.00", ct_baixado_por: "42" };
const provaDe = (change: Row, table = "contas", sourceKey = "1") => prove({
  tenantId: "org", sourceSystem: "legacy", origin: { table, sourceKey }, row: table === "contas" ? conta(change) : change,
  batch: { sourceSnapshot: "s", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance" },
});
const destino = (change: Row) => {
  const money = prepareM04Money(plan, { table: "contas", sourceKey: "1" }, conta(change), provaDe(change) as M04SourceProof);
  return money.kind === "hold" ? money.motive : money.kind;
};
const forma_de = (change: Row) => provaDe({ ...PAGA, ...change })?.settlementProof?.paymentMethod ?? null;

test("a forma antiga se traduz pelo nome gravado no cadastro do retrato, e só quando a tradução é certa", () => {
  const esperado: Record<string, string | null> = {
    51: "cash", 53: "boleto", 54: "card", 55: "pix", 56: "card", 57: "transfer",
    59: "transfer", 52: null, 58: null, 60: null, 61: null, 62: null, 63: null, 64: null, 0: null, 99: null, "": null,
  };
  for (const [codigo, meio] of Object.entries(esperado)) {
    assert.equal(forma_de({ ct_tipdoc: codigo }), meio, `forma ${codigo}`);
    assert.equal(destino({ ...PAGA, ct_tipdoc: codigo }), meio ? "ready" : "forma_pagamento_a_confirmar", `destino ${codigo}`);
    assert.equal(destino({ ...PAGA, ct_tipdoc: codigo, ct_baixado_por: null }), meio ? "ready" : "forma_pagamento_a_confirmar");
  }
  assert.equal(forma_de({ ct_tipdoc: null }), null, "sem forma nunca vira dinheiro");
});

test("D-DONO-3012: Débito em Conta entra como transferência pelo nome do cadastro, com ou sem acento, e nenhum outro débito vai junto", () => {
  const formaDe = (nome: string) => createLegacyM04SourceProver({ accounts, documentTypes: [forma("70", nome, "XX")] })({
    tenantId: "org", sourceSystem: "legacy", origin: { table: "contas", sourceKey: "1" }, row: conta({ ...PAGA, ct_tipdoc: "70" }),
    batch: { sourceSnapshot: "s", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance" },
  })?.settlementProof?.paymentMethod ?? null;
  for (const nome of ["Débito em Conta", "DEBITO EM CONTA", " débito em conta "]) assert.equal(formaDe(nome), "transfer", nome);
  for (const nome of ["Débito", "Débito Automático", "Débito em Conta Garantida"]) assert.equal(formaDe(nome), null, nome);
});

test("D-DONO-3012: quitada com valor pago menor entra quitada com a diferença; a aberta paga em parte não muda", () => {
  const situacao = (change: Row) => {
    const row = conta({ ...PAGA, ...change });
    const money = prepareM04Money(plan, { table: "contas", sourceKey: "1" }, row, provaDe({ ...PAGA, ...change }) ?? {});
    return money.kind === "ready" ? [m04MoneyStatus(money), money.settlement?.cents, money.settlement?.differenceCents] : [money.kind];
  };
  assert.deepEqual(situacao({ ct_valorpago: "99.99" }), ["paid", 9999n, 1n]);
  assert.deepEqual(situacao({ ct_quitado: " s ", ct_valorpago: "40.00" }), ["paid", 4000n, 6000n]);
  assert.deepEqual(situacao({}), ["paid", 10000n, undefined]);
  assert.deepEqual(situacao({ ct_quitado: "N", ct_valorpago: "40.00" }), ["partially_paid", 4000n, undefined], "aberta com pagamento parcial");
  assert.equal(destino({ ...PAGA, ct_valorpago: "40.00", ct_tipdoc: "58" }), "forma_pagamento_a_confirmar", "a forma pendente vem antes");
  assert.equal(destino({ ...PAGA, ct_valorpago: "40.00", ct_banco: "9" }), "conta_bancaria_a_confirmar", "o banco pendente também");
  assert.equal(destino({ ...PAGA, ct_valorpago: "100.01" }), "sobrepagamento");
});

test("o autor da baixa é o que está escrito na conta; sem ele, a paga entra sem autor", () => {
  assert.deepEqual(provaDe(PAGA)?.settlementProof, { author: { table: "usuarios", sourceKey: "42" }, paymentMethod: "cash" });
  for (const ct_baixado_por of [null, "", "  "]) {
    assert.deepEqual(provaDe({ ...PAGA, ct_baixado_por })?.settlementProof, { paymentMethod: "cash" });
    assert.equal(destino({ ...PAGA, ct_baixado_por }), "ready");
  }
  assert.equal(provaDe({})?.settlementProof, undefined, "conta aberta não tem baixa a comprovar");
  assert.equal(destino({}), "ready");
  assert.equal(destino({ ct_pagto: "2026-02-03", ct_valorpago: "40.00" }), "ready", "a paga em parte também comprova a baixa");
});

test("a situação sai das marcas, da quitação e do status; o que não se conhece espera", () => {
  const viva = { state: "open", isTest: false };
  for (const change of [{}, PAGA, { ct_apagado: null }, { ct_quitado: " n " }] as Row[]) assert.deepEqual(provaDe(change)?.accountState, viva);
  for (const change of [
    { ct_canc: null }, { ct_canc: "X" }, { ct_apagado: "X" }, { ct_quitado: null }, { ct_quitado: "" }, { ct_quitado: "X" },
    { ct_status_nome: "Autorizado" }, { ct_status_nome: "Pagamento Pendente" }, { ct_status_cod: "3" },
  ] as Row[]) {
    assert.equal(provaDe(change)?.accountState, undefined, JSON.stringify(change));
    assert.equal(destino(change), "status_desconhecido", JSON.stringify(change));
  }
  assert.equal(destino({ ct_status_nome: "Pagamento Pendente de teste", ct_status_cod: "1" }), "linha_de_teste");
  for (const mark of [{ ct_canc: "S" }, { ct_apagado: "S" }] as Row[]) assert.equal(destino({ ...PAGA, ...mark }), "history");
});

test("o banco só vale quando está no cadastro do retrato, uma vez e sem marca de apagado", () => {
  for (const [ct_banco, esperado] of [["3", "ready"], ["5", "ready"], ["4", "conta_bancaria_a_confirmar"], ["6", "conta_bancaria_a_confirmar"], ["0", "conta_bancaria_a_confirmar"], ["9", "conta_bancaria_a_confirmar"]] as const) {
    assert.equal(destino({ ct_banco }), esperado, ct_banco);
  }
});

test("linha com outra chave, ou tabela sem chave própria no recorte, fica sem prova e para a carga", () => {
  assert.equal(provaDe({ ct_id: "2" }), null);
  assert.deepEqual(provaDe({ bc_id: "3" }, "bancos", "3"), {});
  assert.equal(provaDe({ bc_id: "3" }, "bancos", "4"), null);
  for (const table of ["conta_corrente", "patio_split", "patios", "veiculos", "atendimento_seguradora", "constructor"]) assert.equal(provaDe({}, table), null);
});

test("a carga financeira da virada usa a prova do extrator e exige o cadastro de formas do mesmo retrato", async () => {
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], explicitPermissions: true } as never;
  const names = [...new Set(plan.map(({ table }) => table))];
  const rows = Object.fromEntries(names.map((name) => [name, name === "conta_corrente" ? [{ sourceKey: "1", row: {} }] : []]));
  const input = {
    tenantId, sourceSystem: "legacy", sourceSnapshot: "s", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance",
    columns: [], tables: [], manifest: {},
    m04Projection: { financialMoney: true, inventory, rows, manifest: Object.fromEntries(names.map((name) => [name, rows[name]!.length])) },
  };
  const load = (source: unknown, given: unknown = input, by = actor) => loadLegacyFinance({} as PrismaClient, by, given as never, source as never);
  for (const source of [undefined, { sourceSnapshot: "s" }, { sourceSnapshot: "s", rows: [] }]) {
    await assert.rejects(load(source), { message: "legacy_m04_document_types_required" });
  }
  await assert.rejects(load({ sourceSnapshot: "outro", rows: documentTypes }), { message: "legacy_m04_document_types_snapshot_mismatch" });
  await assert.rejects(load({ sourceSnapshot: "s", rows: documentTypes }, { ...input, m04Projection: undefined }), { message: "legacy_m04_projection_required" });
  await assert.rejects(load({ sourceSnapshot: "s", rows: documentTypes }, { ...input, m04Projection: undefined }, { tenantId, roles: [], permissions: [] } as never), { code: "platform_permission_required" });
  // A prova está ligada: a tabela sem chave comprovada para antes de qualquer acesso ao banco (o cliente daqui não responde).
  await assert.rejects(load({ sourceSnapshot: "s", rows: documentTypes }), { message: "legacy_m04_source_unproven:conta_corrente" });
});
